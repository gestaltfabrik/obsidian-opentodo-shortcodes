import { MarkdownRenderChild, setIcon, Notice, Menu, moment } from "obsidian";
import type { App } from "obsidian";
import type { Task, DueDate } from "./types";
import type { SyncEngine, WriteOutcome } from "./sync";
import { parseBlockOptions, type SortMode } from "./blockoptions";
import { parseFilter, type FilterNode } from "./filter/parser";
import { evaluateFilter } from "./filter/evaluator";
import { extractDefaults } from "./filter/defaults";
import { parseQuickAdd, buildQuickAddPatch } from "./quickadd";
import { attachAutocomplete } from "./autocomplete";
import { autocompleteCreate } from "./tokencreate";
import { t, tf } from "./i18n";
import { todayStr, addDays } from "./dates";
import { TaskEditorModal } from "./taskeditor";
import { confirmDeleteTask } from "./deletetask";
import { noticeForError } from "./notices";

const PRIORITY_CSS_VARS: Record<number, string> = {
  1: "var(--ot-p1)",
  2: "var(--ot-p2)",
  3: "var(--ot-p3)",
  4: "var(--ot-p4)",
};

function filterMentionsSubtasks(node: FilterNode): boolean {
  switch (node.type) {
    case "keyword":
      return node.name === "subtask";
    case "and":
    case "or":
      return filterMentionsSubtasks(node.left) || filterMentionsSubtasks(node.right);
    case "not":
      return filterMentionsSubtasks(node.child);
    default:
      return false;
  }
}

function formatDueLabel(dateStr: string): string {
  const today = todayStr();
  const tomorrowStr = addDays(today, 1);
  const yesterdayStr = addDays(today, -1);

  const lang = moment.locale() || "fr-FR";

  if (dateStr === today) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(0, "day");
  }
  if (dateStr === tomorrowStr) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(1, "day");
  }
  if (dateStr === yesterdayStr) {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-1, "day");
  }

  const d = new Date(dateStr + "T00:00:00");
  const todayDate = new Date(today + "T00:00:00");
  const diffDays = Math.round((d.getTime() - todayDate.getTime()) / 86400000);
  if (diffDays > 0 && diffDays <= 6) {
    return d.toLocaleDateString(lang, { weekday: "long" });
  }

  return d.toLocaleDateString(lang, { day: "numeric", month: "short" });
}

/** Global display settings, read at render time (see plugin settings). */
export interface DisplayOptions {
  allowEdit: boolean;
  /** Clicking a title (or the metadata line) edits inline; off means the
   *  task editor modal (or the OpenTodo page when allowEdit is off too). */
  inlineEdit: boolean;
  allowCreate: boolean;
  showMeta: boolean;
}

export class ShortcodeRenderer extends MarkdownRenderChild {
  private filter: FilterNode | null = null;
  private parseError: string | null = null;
  private unsubscribe: (() => void) | null = null;
  private sortMode: SortMode | null = null;
  private sortDesc = false;
  private limit: number | null = null;
  private more: number | null = null;
  private showSubtasks = false;
  private showSections = false;
  private showCompleted = false;
  private noinput = false;
  private noMeta = false;
  private visibleCount = 0;
  private sectionVisibleCounts: Map<string, number> = new Map();
  /**
   * Text typed in the block's "add a task" field, kept across renders: a
   * poll, or creating a project/label, notifies the store and redraws the
   * block — the field must not lose what is being typed.
   */
  private newTaskDraft = "";
  /** The live "add a task" field of the current render, if any. */
  private newTaskInput: HTMLInputElement | null = null;
  /**
   * True while a "+ Create" POST from that field is in flight. Kept here, not
   * in the autocomplete: the POST notifies the store, the block is redrawn
   * and the field replaced, and the rebuilt autocomplete must still know the
   * token in the box is not resolved yet.
   */
  private newTaskBusy = { creating: false };
  /**
   * True while an inline title editor is open. Rendering then would destroy
   * the field (blurring it, which saves the half-typed text), so renders
   * are postponed until the editor closes.
   */
  private inlineEditOpen = false;
  /** Per-render cleanables (autocomplete popups) — flushed onunload
   * and before each full re-render via `cleanupTransient()`. */
  private onunloadCleanup: Array<() => void> = [];

  constructor(
    containerEl: HTMLElement,
    private source: string,
    private engine: SyncEngine,
    private serverUrl: string,
    private onCreateTask: (title: string, defaults: { projectId: string | null; due: DueDate | null }, labels?: string[], priority?: number | null) => Promise<Task | null>,
    private sourcePath: string,
    private vaultName: string,
    private app: App,
    private display: () => DisplayOptions,
  ) {
    super(containerEl);
    try {
      const opts = parseBlockOptions(source);
      this.sortMode = opts.sortMode;
      this.sortDesc = opts.sortDesc;
      this.limit = opts.limit;
      this.more = opts.more;
      this.showSubtasks = opts.subtasks;
      this.showSections = opts.sections;
      this.showCompleted = opts.showCompleted;
      this.noinput = opts.noinput;
      this.noMeta = opts.nometa;
      this.visibleCount = this.more ?? 0;
      this.filter = parseFilter(opts.filterSource);
    } catch (e: unknown) {
      this.parseError = e instanceof Error ? e.message : String(e);
    }
  }

  onload() {
    this.subscribe();
    this.render();
  }

  private subscribe() {
    const cb = () => this.render();
    this.engine.addListener(cb);
    this.unsubscribe = () => this.engine.removeListener(cb);
  }

  /**
   * The plugin rebuilds its SyncEngine on connect/disconnect — follow the
   * new instance so the block keeps receiving updates and redraws.
   */
  setEngine(engine: SyncEngine) {
    if (engine === this.engine) return;
    this.unsubscribe?.();
    this.engine = engine;
    this.subscribe();
    this.render();
  }

  onunload() {
    this.unsubscribe?.();
    for (const fn of this.onunloadCleanup) fn();
    this.onunloadCleanup = [];
    // The editor is gone with the DOM. A flag left set would postpone every
    // render of a block loaded again on the same instance.
    this.inlineEditOpen = false;
  }

  private render() {
    // An inline title editor owns part of this DOM: redrawing now would
    // replace the field and save what is typed so far. Nothing is lost: both
    // ways out of the editor (save and cancel, editTaskTitle) end with a
    // render(), which redraws what was postponed here.
    if (this.inlineEditOpen) return;
    const el = this.containerEl;
    const hadFocus = this.newTaskInput !== null
      && el.ownerDocument.activeElement === this.newTaskInput;
    // Popups from the previous render reference removed DOM nodes —
    // destroy them before rebuilding.
    for (const fn of this.onunloadCleanup) fn();
    this.onunloadCleanup = [];
    this.newTaskInput = null;
    el.empty();
    el.addClass("opentodo-shortcode");
    try {
      this.renderInner(el);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      el.createDiv({ cls: "opentodo-error", text: tf("render-error")(msg) });
    }
    // The field was being typed in when the store notified: put the caret
    // back where the user left it (restored draft, end of text).
    // Through a method: TS cannot see renderInner assigning the property.
    const live = this.liveNewTaskInput();
    if (hadFocus && live) {
      live.focus();
      const end = live.value.length;
      live.setSelectionRange(end, end);
    }
  }

  /** The "add a task" field of the current DOM, if it was rendered. */
  private liveNewTaskInput(): HTMLInputElement | null {
    return this.newTaskInput;
  }

  private renderInner(el: HTMLElement) {
    if (this.parseError) {
      el.createDiv({ cls: "opentodo-error", text: tf("filter-error")(this.parseError) });
      return;
    }

    if (!this.filter) return;

    if (!this.engine.loaded) {
      // Disk-cache hydration: if data was restored from the previous
      // session, render it immediately instead of "loading…" — the
      // ongoing initialLoad() will re-render when it completes.
      const hasHydratedData = this.engine.tasks.size > 0;
      if (!hasHydratedData || this.engine.loadError) {
        if (this.engine.loadError) {
          const errEl = el.createDiv({ cls: "opentodo-error" });
          errEl.createSpan({ text: tf("load-error")(this.engine.loadError) });
          const retryBtn = errEl.createEl("button", {
            cls: "ot-more-btn ot-retry-btn",
            text: t("retry"),
          });
          retryBtn.addEventListener("click", () => {
            retryBtn.setAttribute("disabled", "true");
            retryBtn.setText(t("loading"));
            // retry() notifies listeners on both success and failure, which
            // re-renders this block — no explicit render() here.
            void this.engine.retry();
          });
          if (hasHydratedData) {
            // Show cached data below the error banner (offline reading)
            this.renderTaskData(el);
          }
          return;
        }
        el.createDiv({ cls: "ot-loading", text: t("loading") });
        return;
      }
    }

    const allTasks = Array.from(this.engine.tasks.values());
    const matched = this.filterTasks(allTasks);

    // Header: count + refresh
    const header = el.createDiv({ cls: "ot-header" });
    const openCount = matched.filter((t) => !t.completed_at).length;
    const doneCount = matched.filter((t) => t.completed_at).length;
    const countEl = header.createSpan({ cls: "ot-count" });
    countEl.setText(tf("task-count")(openCount, doneCount));

    header.createSpan({ cls: "ot-header-sep", text: "·" });
    const refreshBtn = header.createEl("button", { cls: "ot-refresh-btn" });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.setAttribute("aria-label", t("refresh"));
    refreshBtn.addEventListener("click", () => {
      refreshBtn.setAttribute("disabled", "true");
      this.engine
        .refresh()
        .catch(() => { /* rendered state unchanged */ })
        .finally(() => this.render());
    });

    // New task input (hidden by the `noinput` block option or the global
    // "Add tasks" setting)
    if (!this.noinput && this.display().allowCreate) {
      this.renderNewTaskInput(el);
    }

    // Task list
    if (matched.length === 0) {
      el.createDiv({ cls: "ot-empty", text: t("empty") });
    } else if (this.showSections) {
      this.renderWithSections(el, matched);
    } else {
      this.renderTaskList(el, matched);
    }
  }

  /** Shared by the loaded path and the hydrated-cache path. */
  private renderTaskData(el: HTMLElement) {
    const allTasks = Array.from(this.engine.tasks.values());
    const matched = this.filterTasks(allTasks);

    // Header: count only (no refresh — the load path shows it)
    const header = el.createDiv({ cls: "ot-header" });
    const openCount = matched.filter((t) => !t.completed_at).length;
    const doneCount = matched.filter((t) => t.completed_at).length;
    const countEl = header.createSpan({ cls: "ot-count" });
    countEl.setText(tf("task-count")(openCount, doneCount));

    // No new-task input while not loaded (writes would race the initial load)

    // Task list
    if (matched.length === 0) {
      el.createDiv({ cls: "ot-empty", text: t("empty") });
    } else if (this.showSections) {
      this.renderWithSections(el, matched);
    } else {
      this.renderTaskList(el, matched);
    }
  }

  /** Filter + subtask expansion + sort, shared by both render paths. */
  private filterTasks(allTasks: Task[]): Task[] {
    let matched = evaluateFilter(this.filter!, allTasks, this.engine, {
      includeCompleted: this.showCompleted,
    });

    // By default only root tasks are listed; but if the filter explicitly
    // targets subtasks, don't strip them out.
    if (!filterMentionsSubtasks(this.filter!)) {
      matched = matched.filter((t) => !t.parent_id);
    }

    if (this.showSubtasks) {
      const matchedIds = new Set(matched.map((t) => t.id));
      const subtasks = allTasks.filter(
        (t) => t.parent_id && matchedIds.has(t.parent_id) && !t.deleted_at,
      );
      matched = [...matched, ...subtasks];
    }

    matched.sort((a, b) => {
      if (a.completed_at && !b.completed_at) return 1;
      if (!a.completed_at && b.completed_at) return -1;

      let cmp = 0;
      switch (this.sortMode) {
        case "due":
          if (a.due && b.due) cmp = a.due.date.localeCompare(b.due.date);
          else if (a.due && !b.due) cmp = -1;
          else if (!a.due && b.due) cmp = 1;
          break;
        case "created":
          cmp = a.created_at - b.created_at;
          break;
        case "title":
          // `?? ""`: an entity rebuilt from sync ops may not carry a title yet.
          cmp = (a.title ?? "").localeCompare(b.title ?? "");
          break;
        case "priority":
        default:
          if ((a.priority ?? 4) !== (b.priority ?? 4)) {
            cmp = (a.priority ?? 4) - (b.priority ?? 4);
          } else if (a.due && b.due) {
            cmp = a.due.date.localeCompare(b.due.date);
          } else if (a.due && !b.due) {
            cmp = -1;
          } else if (!a.due && b.due) {
            cmp = 1;
          }
          break;
      }
      return this.sortDesc ? -cmp : cmp;
    });

    return matched;
  }

  private renderTaskList(el: HTMLElement, tasks: Task[]) {
    let displayTasks: Task[];
    let showMoreBtn = false;

    if (this.limit !== null) {
      displayTasks = tasks.slice(0, this.limit);
    } else if (this.more !== null) {
      if (this.visibleCount <= 0) this.visibleCount = this.more;
      displayTasks = tasks.slice(0, this.visibleCount);
      showMoreBtn = this.visibleCount < tasks.length;
    } else {
      displayTasks = tasks;
    }

    const listEl = el.createDiv({ cls: "ot-task-list" });
    this.renderTaskItems(listEl, displayTasks);

    if (showMoreBtn) {
      const remaining = tasks.length - this.visibleCount;
      const btn = el.createEl("button", {
        cls: "ot-more-btn",
        text: tf("show-more")(remaining),
      });
      btn.addEventListener("click", () => {
        this.visibleCount += this.more!;
        this.render();
      });
    }
  }

  private renderWithSections(el: HTMLElement, tasks: Task[]) {
    const sectionMap = new Map<string, Task[]>();
    const noSection: Task[] = [];
    const sectionOrder: string[] = [];

    for (const task of tasks) {
      if (task.parent_id) continue;
      const sid = task.section_id ?? "";
      if (!sid) {
        noSection.push(task);
      } else {
        if (!sectionMap.has(sid)) {
          sectionMap.set(sid, []);
          sectionOrder.push(sid);
        }
        sectionMap.get(sid)!.push(task);
      }
    }

    const subtasksByParent = new Map<string, Task[]>();
    if (this.showSubtasks) {
      for (const task of tasks) {
        if (!task.parent_id) continue;
        const list = subtasksByParent.get(task.parent_id) ?? [];
        list.push(task);
        subtasksByParent.set(task.parent_id, list);
      }
    }

    if (noSection.length > 0) {
      this.renderSectionBlock(el, null, noSection, subtasksByParent);
    }
    for (const sid of sectionOrder) {
      const sectionTasks = sectionMap.get(sid)!;
      this.renderSectionBlock(el, sid, sectionTasks, subtasksByParent);
    }
  }

  private renderSectionBlock(
    el: HTMLElement,
    sectionId: string | null,
    tasks: Task[],
    subtasksByParent: Map<string, Task[]>,
  ) {
    const sectionKey = sectionId ?? "__none__";
    const sectionName = sectionId ? (this.engine.getSectionName(sectionId) ?? sectionId) : null;

    const wrapper = el.createDiv({ cls: "ot-section" });

    if (sectionName) {
      wrapper.createDiv({ cls: "ot-section-header", text: sectionName });
    }

    let displayTasks: Task[];
    let showMoreBtn = false;

    if (this.limit !== null) {
      displayTasks = tasks.slice(0, this.limit);
    } else if (this.more !== null) {
      const visible = this.sectionVisibleCounts.get(sectionKey) ?? this.more;
      displayTasks = tasks.slice(0, visible);
      showMoreBtn = visible < tasks.length;
    } else {
      displayTasks = tasks;
    }

    const listEl = wrapper.createDiv({ cls: "ot-task-list" });

    if (this.showSubtasks) {
      for (const task of displayTasks) {
        const children = subtasksByParent.get(task.id);
        this.renderTask(listEl, task, 0, children);
        if (children) {
          const subList = listEl.createDiv({ cls: "ot-subtask-group" });
          for (const child of children) {
            this.renderTask(subList, child, 1);
          }
        }
      }
    } else {
      for (const task of displayTasks) {
        this.renderTask(listEl, task, 0);
      }
    }

    if (showMoreBtn) {
      const visible = this.sectionVisibleCounts.get(sectionKey) ?? this.more!;
      const remaining = tasks.length - visible;
      const btn = wrapper.createEl("button", {
        cls: "ot-more-btn",
        text: tf("show-more")(remaining),
      });
      btn.addEventListener("click", () => {
        const cur = this.sectionVisibleCounts.get(sectionKey) ?? this.more!;
        this.sectionVisibleCounts.set(sectionKey, cur + this.more!);
        this.render();
      });
    }
  }

  private renderTaskItems(listEl: HTMLElement, displayTasks: Task[]) {
    if (this.showSubtasks) {
      const parentIds = new Set(displayTasks.filter((t) => !t.parent_id).map((t) => t.id));
      const childrenOf = new Map<string, Task[]>();
      const roots: Task[] = [];
      for (const task of displayTasks) {
        if (task.parent_id && parentIds.has(task.parent_id)) {
          const list = childrenOf.get(task.parent_id) ?? [];
          list.push(task);
          childrenOf.set(task.parent_id, list);
        } else if (!task.parent_id) {
          roots.push(task);
        } else {
          roots.push(task);
        }
      }
      for (const task of roots) {
        const children = childrenOf.get(task.id);
        this.renderTask(listEl, task, 0, children);
        if (children) {
          const subList = listEl.createDiv({ cls: "ot-subtask-group" });
          for (const child of children) {
            this.renderTask(subList, child, 1);
          }
        }
      }
    } else {
      for (const task of displayTasks) {
        this.renderTask(listEl, task, 0);
      }
    }
  }

  private renderTask(listEl: HTMLElement, task: Task, depth = 0, children?: Task[], isLastChild = false) {
    const row = listEl.createDiv({ cls: "ot-task" });
    row.setAttribute("data-task-id", task.id);
    if (depth > 0) {
      row.addClass("ot-task--subtask");
    }
    if (children && children.length > 0) {
      row.addClass("ot-task--has-subtasks");
    }
    if (task.completed_at) row.addClass("ot-task--done");
    if (task.pending || task.queued) row.addClass("ot-task--pending");

    if (task.due && !task.completed_at) {
      const today = todayStr();
      if (task.due.date < today) {
        row.addClass("ot-task--overdue");
      } else if (task.due.date === today) {
        row.addClass("ot-task--due-today");
      }
    }

    const prio = task.priority ?? 4;
    const color = PRIORITY_CSS_VARS[prio] ?? PRIORITY_CSS_VARS[4];
    // `pending`: a queued creation, no server id yet (no OpenTodo link until
    // the outbox has sent it). `queued`: the row has unsent changes, shown
    // with the same badge. Both stay editable: new writes simply join the
    // queue behind the ones already waiting.
    const pending = task.pending === true;
    const queued = pending || task.queued === true;
    const inlineEdit = this.display().inlineEdit;
    const canEdit = this.display().allowEdit;

    // Checkbox (round, colored by priority) — a static marker in read-only mode
    const checkWrap = row.createDiv({ cls: "ot-check-wrap" });
    const markCls = "ot-check" + (task.completed_at ? " ot-check--done" : "");
    if (canEdit) {
      const checkBtn = checkWrap.createEl("button", { cls: markCls });
      checkBtn.style.setProperty("--ot-prio-color", color);
      if (task.completed_at) setIcon(checkBtn, "check");
      checkBtn.addEventListener("click", (e) => {
        // Marking the task done is the checkbox's job, not the row's (the row
        // is a click target when inline editing is off).
        e.stopPropagation();
        checkBtn.setAttribute("disabled", "true");
        const toggle = task.completed_at
          ? this.engine.pushReopenTask(task.id)
          : this.engine.pushCompleteTask(task.id);
        toggle
          .then((outcome) => this.notifyQueued(outcome))
          .catch((e: unknown) => {
            const msg = e instanceof Error ? e.message : String(e);
            noticeForError(msg, tf("update-failed")(msg));
            // Re-enable so the user can retry without waiting for a re-render
            checkBtn.removeAttribute("disabled");
          });
      });
    } else {
      const checkMark = checkWrap.createDiv({ cls: markCls + " ot-check--static" });
      checkMark.style.setProperty("--ot-prio-color", color);
      if (task.completed_at) setIcon(checkMark, "check");
    }

    const body = row.createDiv({ cls: "ot-task-body" });

    // Line 1: title. Click edits inline (the task lives in Obsidian first),
    // or opens the editor modal / the task page depending on the display
    // settings; Ctrl/Cmd+click always opens the task in OpenTodo.
    const titleRow = body.createDiv({ cls: "ot-title-row" });
    const titleEl = titleRow.createSpan({ cls: "ot-title", text: task.title });
    titleEl.setAttribute("role", "button");
    titleEl.setAttribute("tabindex", "0");
    // Read-only mode, or inline editing off: clicking the title no longer
    // puts a field in place, so it gets the pointer cursor.
    if (!canEdit || !inlineEdit) titleEl.addClass("ot-title--open");

    // Queued creation or queued changes: say it is waiting, whatever the
    // display settings.
    if (queued) {
      const badge = titleRow.createSpan({ cls: "ot-pending-badge", text: t("badge.pending") });
      badge.setAttribute("title", t("badge.pending"));
    }

    // Subtask "+" shown on hover (same action as the context menu entry)
    if (canEdit) {
      const addSubBtn = titleRow.createEl("button", { cls: "ot-add-subtask-btn" });
      setIcon(addSubBtn, "plus");
      addSubBtn.setAttribute("aria-label", t("add-subtask"));
      addSubBtn.setAttribute("title", t("add-subtask"));
      addSubBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.addSubtaskTo(task);
      });
    }

    /**
     * What a click on the task does (title, or the whole row when inline
     * editing is off): the inline editor, the task editor modal, or the
     * task page in OpenTodo, depending on the display settings.
     */
    const activateTask = (modifierClick: boolean) => {
      // Selecting the text of a task to copy it must not open anything.
      if (this.containerEl.ownerDocument.getSelection()?.toString()) return;
      // Ctrl/Cmd+click always opens the task in OpenTodo; read-only mode
      // has nothing else to offer. A queued creation has no page there yet.
      if (!canEdit || modifierClick) {
        if (!pending) this.openTaskInApp(task);
        return;
      }
      if (inlineEdit) this.editTaskTitle(task);
      else new TaskEditorModal(this.app, this.engine, task).open();
    };

    titleEl.addEventListener("click", (e) => {
      e.preventDefault();
      // Acting on the title must not fire the row handler below (it would
      // open the same thing twice).
      e.stopPropagation();
      activateTask(e.ctrlKey || e.metaKey);
    });
    titleEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activateTask(e.ctrlKey || e.metaKey);
      }
    });

    // The whole row is the click target - title, metadata, and the empty
    // space around them - whatever the display settings: the pointer never
    // lands on dead text. The checkbox (mark as done) and the "+" subtask
    // button keep their own action, and the title has its own handler
    // (keyboard, Ctrl/Cmd+click).
    row.addClass("ot-task--clickable");
    // The checkbox and the "+" button stop the propagation themselves.
    row.addEventListener("click", (e) => {
      e.preventDefault();
      activateTask(e.ctrlKey || e.metaKey);
    });

    // Context menu (right-click on the row). A queued creation gets the
    // reduced menu, in read-only mode too: it has no server task to edit, and
    // a mistaken entry must be removable from the queue (the item never left
    // this device, dropping it is not an edit of the server data). Editing it
    // goes through the checkbox, the title and the "+" button, which all work.
    if (pending) {
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.openQueuedMenu(e, task);
      });
    } else if (canEdit) {
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.openTaskMenu(e, task);
      });
    }

    // Line 2: metadata
    const hasChildren = children && children.length > 0;
    const hasMeta = task.due || prio < 4 || task.project_id || (task.labels ?? []).length > 0
      || hasChildren || task.recurrence || task.habit;
    // The `nometa` block option overrides the global "Task metadata" setting.
    if (hasMeta && !this.noMeta && this.display().showMeta) {
      const meta = body.createDiv({ cls: "ot-meta" });

      // Due date
      if (task.due) {
        const dueEl = meta.createSpan({ cls: "ot-due" });
        const today = todayStr();
        if (task.due.date < today && !task.completed_at) {
          dueEl.addClass("ot-due--overdue");
        }
        const icon = dueEl.createSpan({ cls: "ot-due-icon" });
        setIcon(icon, "calendar");
        const label = formatDueLabel(task.due.date);
        dueEl.createSpan({ text: task.due.time ? `${label} ${task.due.time}` : label });
      }

      // Priority
      if (prio < 4) {
        const prioEl = meta.createSpan({ cls: `ot-prio ot-prio--${prio}` });
        const prioIcon = prioEl.createSpan({ cls: "ot-prio-icon" });
        setIcon(prioIcon, "bar-chart-2");
        prioEl.createSpan({ text: `P${prio}` });
      }

      // Project
      if (task.project_id) {
        const projName = this.engine.getProjectName(task.project_id);
        if (projName) {
          const projEl = meta.createSpan({ cls: "ot-project" });
          const projIcon = projEl.createSpan({ cls: "ot-project-icon" });
          setIcon(projIcon, "folder");
          projEl.createSpan({ text: projName });
        }
      }

      // Recurrence / habit badges (synced data, read-only here)
      if (task.recurrence) {
        const recEl = meta.createSpan({ cls: "ot-recurrence", attr: { title: t("badge.recurring") } });
        const recIcon = recEl.createSpan({ cls: "ot-badge-icon" });
        setIcon(recIcon, "repeat");
        recEl.createSpan({ text: t("badge.recurring") });
      }
      if (task.habit) {
        const habitEl = meta.createSpan({ cls: "ot-habit", attr: { title: t("badge.habit") } });
        const habitIcon = habitEl.createSpan({ cls: "ot-badge-icon" });
        setIcon(habitIcon, "flame");
        habitEl.createSpan({ text: t("badge.habit") });
      }

      // Subtask count
      if (hasChildren) {
        const done = children.filter((c) => c.completed_at).length;
        const total = children.length;
        const subEl = meta.createSpan({ cls: "ot-subtask-count" });
        const subIcon = subEl.createSpan({ cls: "ot-subtask-icon" });
        setIcon(subIcon, "git-merge");
        subEl.createSpan({ text: `${done}/${total}` });
      }

      // Labels
      for (const lid of task.labels ?? []) {
        const lname = this.engine.getLabelName(lid);
        if (lname) {
          meta.createSpan({ cls: "ot-label", text: lname });
        }
      }
    }
  }

  /** Open the task page on the OpenTodo server in a new tab. */
  private openTaskInApp(task: Task) {
    window.open(
      `${this.serverUrl}/?task=${encodeURIComponent(task.id)}`,
      "_blank",
      "noopener",
    );
  }

  /**
   * Context menu of a queued creation: it has no server id yet, so there is
   * no server task to edit or open - only dropping it from the queue (a
   * mistaken entry). The edits queued behind the creation go with it.
   */
  private openQueuedMenu(evt: MouseEvent, task: Task) {
    const menu = new Menu();
    menu.addItem((item) =>
      item.setTitle(t("queue.remove")).setIcon("trash").onClick(() => {
        this.engine.dropOutboxItem(task.id);
        new Notice(tf("queue.removed")(task.title));
      }),
    );
    menu.showAtMouseEvent(evt);
  }

  /** Context menu: quick date/priority edits, title, subtask, delete. */
  private openTaskMenu(evt: MouseEvent, task: Task) {
    const menu = new Menu();

    // Quick due-date actions
    menu.addItem((item) =>
      item.setTitle(t("due-today")).setIcon("calendar-check").onClick(async () => {
        await this.updateTaskSafe(task.id, { due: { date: todayStr() } });
      }),
    );
    menu.addItem((item) =>
      item.setTitle(t("due-tomorrow")).setIcon("calendar-plus").onClick(async () => {
        await this.updateTaskSafe(task.id, { due: { date: addDays(todayStr(), 1) } });
      }),
    );
    menu.addItem((item) =>
      item.setTitle(t("due-next-week")).setIcon("calendar-clock").onClick(async () => {
        await this.updateTaskSafe(task.id, { due: { date: addDays(todayStr(), 7) } });
      }),
    );
    if (task.due) {
      menu.addItem((item) =>
        item.setTitle(t("clear-due")).setIcon("calendar-x").onClick(async () => {
          await this.updateTaskSafe(task.id, { due: null });
        }),
      );
    }

    menu.addSeparator();

    // Priorities (flat list — Obsidian Menu has no submenus)
    for (const p of [1, 2, 3, 4]) {
      menu.addItem((item) =>
        item.setTitle(`${t("priority")} P${p}`).onClick(async () => {
          await this.updateTaskSafe(task.id, { priority: p });
        }),
      );
    }

    menu.addSeparator();

    // Labels live in the task editor modal now (the menu no longer carries
    // the toggle list), and "Edit title" is gone too: clicking the title is
    // the inline edit, and the menu only exists while editing is allowed.
    menu.addItem((item) =>
      item.setTitle(t("edit-task")).setIcon("square-pen").onClick(() => {
        new TaskEditorModal(this.app, this.engine, task).open();
      }),
    );

    // The link to the server used to be an icon on the title row; it lives
    // in the menu now (the row stays clean). A queued creation never reaches
    // this menu: it only has the reduced one (openQueuedMenu), without a
    // server id to link to.
    menu.addItem((item) =>
      item.setTitle(t("view-on-server")).setIcon("external-link").onClick(() => {
        this.openTaskInApp(task);
      }),
    );

    menu.addItem((item) =>
      item.setTitle(t("add-subtask")).setIcon("git-branch").onClick(() => {
        this.addSubtaskTo(task);
      }),
    );

    menu.addItem((item) =>
      item
        .setTitle(t("delete-task"))
        .setIcon("trash-2")
        .onClick(() => {
          // A real modal asks the question; the old two-item Menu did not
          // read as a confirmation.
          confirmDeleteTask(this.app, this.engine, task);
        }),
    );

    menu.showAtMouseEvent(evt);
  }

  /**
   * PATCH wrapper with error notice. Returns how the write ended (null when
   * it failed) so the caller can word its own notice: a change made offline
   * waits in the queue instead of failing.
   */
  private async updateTaskSafe(id: string, patch: Partial<Task>): Promise<WriteOutcome | null> {
    try {
      const outcome = await this.engine.pushUpdateTask(id, patch);
      this.notifyQueued(outcome);
      return outcome;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      noticeForError(msg, tf("update-failed")(msg));
      return null;
    }
  }

  /** Say that a change was kept in the queue (the server was unreachable). */
  private notifyQueued(outcome: WriteOutcome): void {
    if (outcome === "queued") new Notice(t("change-queued"));
  }

  /** Inline title edit: replaces the row with an input, Enter saves. */
  private editTaskTitle(task: Task) {
    const titleEl = this.containerEl.querySelector<HTMLElement>(
      `[data-task-id="${CSS.escape(task.id)}"] .ot-title`,
    );
    if (!titleEl) return;

    const input = this.containerEl.ownerDocument.body.createEl("input", {
      type: "text",
      cls: "ot-title-input",
    });
    input.value = task.title;
    titleEl.replaceWith(input);
    input.focus();
    input.select();

    // Renders are postponed while the editor is open (see render()): a
    // store notification — a poll, or the project/label the user is
    // creating from the popup — must not replace the field mid-edit.
    this.inlineEditOpen = true;

    const autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: autocompleteCreate(this.engine),
    });
    this.onunloadCleanup.push(() => autocomplete.destroy());

    let settled = false; // guards against double save (Enter + blur) and
    // against blur fired by DOM removal after Escape cancel

    const save = async () => {
      if (settled) return;
      settled = true;
      this.inlineEditOpen = false;
      autocomplete.destroy();
      const raw = input.value.trim();
      // Compare the *fields* the text resolves to, not the raw string: a
      // title that already carries "@label"/"#project" is unchanged when
      // the name is picked from the popup, yet the label and project must
      // still be attached. Unrecognized text stays in the title.
      const patch = raw ? buildQuickAddPatch(task, parseQuickAdd(raw, this.engine)) : {};
      if (Object.keys(patch).length > 0) {
        const outcome = await this.updateTaskSafe(task.id, patch);
        // Queued offline: updateTaskSafe already said the change is waiting.
        if (outcome === "sent") new Notice(t("title-saved"));
      }
      // Redraw (the update notified the store already, but a failed PATCH
      // does not: this also restores the row in that case).
      this.render();
    };

    const cancel = () => {
      settled = true;
      this.inlineEditOpen = false;
      autocomplete.destroy();
      this.render();
    };

    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (autocomplete.isOpen() || autocomplete.isBusy()) return;
      if (e.key === "Enter") {
        input.disabled = true;
        void save();
      } else if (e.key === "Escape") {
        cancel();
      }
    });
    input.addEventListener("blur", () => {
      if (settled) return;
      // A click on a suggestion keeps the focus in the field (the popup
      // prevents the focus change) and a "+ Create" runs a POST before
      // completing the token: give both the time to land before deciding
      // that the editor was really left.
      window.setTimeout(() => {
        if (settled) return;
        if (autocomplete.isOpen() || autocomplete.isBusy()) return;
        if (input.ownerDocument.activeElement === input) return;
        void save();
      }, 250);
    });
  }

  /**
   * Modal asking for a subtask title, creating it under `parent`.
   * Replaces window.prompt, which is broken in Obsidian mobile webviews.
   */
  private addSubtaskTo(parent: Task) {
    const doc = this.containerEl.ownerDocument;
    const overlay = doc.body.createDiv({ cls: "ot-modal-overlay" });
    const box = overlay.createDiv({ cls: "ot-modal-box" });
    box.createDiv({ cls: "ot-modal-label", text: t("subtask-of").replace("{title}", parent.title) });
    const input = box.createEl("input", {
      type: "text",
      cls: "ot-modal-input",
      placeholder: t("subtask-placeholder"),
    });
    const btns = box.createDiv({ cls: "ot-modal-btns" });
    const cancelBtn = btns.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const okBtn = btns.createEl("button", { cls: "mod-cta", text: t("create") });

    const autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: autocompleteCreate(this.engine),
    });
    const close = () => {
      autocomplete.destroy();
      overlay.remove();
    };

    let busy = false;
    const create = async () => {
      // Enter + click (or two Enter presses) must not create the subtask twice.
      if (busy) return;
      const raw = input.value.trim();
      if (!raw) return close();
      // Same quick-add syntax as task creation: @label #project p1 p2 demain…
      const qa = parseQuickAdd(raw, this.engine);
      if (!qa.title) return close();
      busy = true;
      okBtn.setAttribute("disabled", "true");
      try {
        const created = await this.engine.pushCreateSubtask(parent.id, qa.title, {
          projectId: qa.projectId ?? parent.project_id,
          // Inherit the parent's due date so the subtask stays visible in
          // date-filtered blocks (e.g. "due = today")
          due: qa.due ?? parent.due,
          // @labels typed in the subtask title (they used to be dropped).
          labels: qa.labels,
        });
        new Notice(created.pending ? tf("task-queued")(created.title) : tf("task-created")(qa.title));
        close();
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        noticeForError(msg, tf("create-failed")(msg));
        busy = false;
        okBtn.removeAttribute("disabled");
      }
    };

    okBtn.addEventListener("click", () => void create());
    cancelBtn.addEventListener("click", close);
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (autocomplete.isOpen() || autocomplete.isBusy()) return;
      if (e.key === "Enter") void create();
      if (e.key === "Escape") close();
    });
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) close();
    });

    input.focus();
  }

  private renderNewTaskInput(el: HTMLElement) {
    const row = el.createDiv({ cls: "ot-new-task" });

    const plusIcon = row.createSpan({ cls: "ot-new-plus" });
    setIcon(plusIcon, "plus");

    const input = row.createEl("input", {
      type: "text",
      cls: "ot-new-input",
      placeholder: t("add-task"),
    });
    // What was typed before a redraw (see newTaskDraft).
    input.value = this.newTaskDraft;
    this.newTaskInput = input;
    input.addEventListener("input", () => {
      this.newTaskDraft = input.value;
    });

    const autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: autocompleteCreate(this.engine),
      busyState: this.newTaskBusy,
      onComplete: (value) => {
        // Creating a project/label notifies the store, so the field has
        // probably been rebuilt while the POST was in flight: push the
        // completed token into the live field and into the draft.
        this.newTaskDraft = value;
        if (this.newTaskInput && this.newTaskInput !== input) {
          this.newTaskInput.value = value;
        }
      },
    });
    this.onunloadCleanup.push(() => autocomplete.destroy());

    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (autocomplete.isOpen() || autocomplete.isBusy()) return;
      if (e.key === "Enter" && input.value.trim()) {
        input.disabled = true;

        const qa = parseQuickAdd(input.value.trim(), this.engine);

        const filterDefaults = this.filter
          ? extractDefaults(this.filter, this.engine)
          : { projectId: null, due: null };

        const merged = {
          projectId: qa.projectId ?? filterDefaults.projectId,
          due: qa.due ?? filterDefaults.due,
        };

        this.onCreateTask(qa.title, merged, qa.labels, qa.priority)
          .then((created) => {
            // The creation notified the store: the block was redrawn and
            // `input` is a detached node by now — always talk to the live
            // field.
            const field = this.newTaskInput ?? input;
            if (created) {
              this.newTaskDraft = "";
              field.value = "";
            }
            field.disabled = false;
            field.focus();
          })
          .catch(() => {
            const field = this.newTaskInput ?? input;
            field.disabled = false;
            field.focus();
          });
      }
    });
  }
}
