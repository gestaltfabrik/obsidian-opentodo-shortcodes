import { MarkdownRenderChild, setIcon, Notice } from "obsidian";
import type { App } from "obsidian";
import type { Task, DueDate } from "./types";
import type { SyncEngine, WriteOutcome } from "./sync";
import { parseBlockOptions, type SortMode } from "./blockoptions";
import { parseFilter, type FilterNode } from "./filter/parser";
import { sectionOf } from "./filter/evaluator";
import { extractDefaults } from "./filter/defaults";
import { groupBySection } from "./grouping";
import {
  selectTasks,
  pageRows,
  pageTasks,
  rowState,
  metaParts,
  hasMetadata,
  splitRoots,
  subtaskCounts,
  filterPinsProject,
  sectionHeaderText,
  emptyStage,
  SelectionMemo,
  type MetaParts,
  type SubtaskCount,
} from "./tasklist";
import { formatDueLabel } from "./duelabel";
import { parseQuickAdd } from "./quickadd";
import { attachAutocomplete } from "./autocomplete";
import { autocompleteCreate } from "./tokencreate";
import { InlineTitleEditor } from "./inlineedit";
import { openQueuedMenu, openTaskMenu, type MenuHost } from "./taskmenu";
import { t, tf } from "./i18n";
import { todayStr } from "./dates";
import { TaskEditorModal } from "./taskeditor";
import { SubtaskModal } from "./subtaskmodal";
import { noticeForFailure } from "./notices";
import { errorMessage, isOfflineFailure } from "./neterror";

const PRIORITY_CSS_VARS: Record<number, string> = {
  1: "var(--ot-p1)",
  2: "var(--ot-p2)",
  3: "var(--ot-p3)",
  4: "var(--ot-p4)",
};

/**
 * Ring drawn next to the subtask count: an unfilled circle whose outline is
 * filled up to `progress` (0 to 1), the way the OpenTodo app shows how much
 * of a task's subtasks are done. SVG, so the stroke stays crisp at any zoom;
 * the arc starts at 12 o'clock (rotation is set in the stylesheet).
 */
function drawSubtaskRing(el: HTMLElement, progress: number) {
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const svg = el.createSvg("svg", {
    cls: "ot-subtask-ring",
    attr: { viewBox: "0 0 16 16", "aria-hidden": "true" },
  });
  svg.createSvg("circle", {
    cls: "ot-ring-track",
    attr: { cx: 8, cy: 8, r: radius },
  });
  // Nothing done yet: the track alone (a round cap would leave a dot).
  if (progress <= 0) return;
  svg.createSvg("circle", {
    cls: "ot-ring-value",
    attr: {
      cx: 8,
      cy: 8,
      r: radius,
      // One dash as long as the done share, then a gap at least as long as
      // the whole circle: nothing is drawn twice.
      "stroke-dasharray": `${circumference * progress} ${circumference}`,
    },
  });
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
  /**
   * The block's filter. A filter that does not parse leaves the empty node
   * (every open task) and sets `parseError`: render stops on the error before
   * the filter is ever read, so no guard or non-null assertion is needed
   * (R25).
   */
  private filter: FilterNode = { type: "all" };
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
  /**
   * True when the block's filter names a project (#Work, ##Work): its section
   * headers then print the section name alone (see sectionHeaderText).
   */
  private pinnedToProject = false;
  private visibleCount = 0;
  private sectionVisibleCounts: Map<string, number> = new Map();
  /** Memo of the filtered list, keyed on the store version and the day. */
  private selection = new SelectionMemo();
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
   * The inline title editor of this block (src/inlineedit.ts): rendering while
   * a field is open would destroy it (blurring it, which saves the half-typed
   * text), so renders are postponed until it closes (B22).
   */
  private inlineEditor: InlineTitleEditor;
  /** What the context menus need from this block (src/taskmenu.ts). */
  private menuHost: MenuHost;
  /** Per-render cleanables (autocomplete popups) — flushed onunload
   * and before each full re-render via `cleanupTransient()`. */
  private onunloadCleanup: Array<() => void> = [];
  /**
   * Subtasks of every task in the account, by parent id, rebuilt on each
   * render: the "2/3" badge must show on a task whose subtasks are not
   * listed in the block (`subtasks` option off).
   */
  private subtaskCounts: Map<string, SubtaskCount> = new Map();

  constructor(
    containerEl: HTMLElement,
    private source: string,
    private engine: SyncEngine,
    private serverUrl: () => string,
    private onCreateTask: (title: string, defaults: { projectId: string | null; due: DueDate | null }, labels?: string[], priority?: number | null) => Promise<Task | null>,
    private sourcePath: string,
    private vaultName: string,
    private app: App,
    private display: () => DisplayOptions,
    /**
     * Whether the plugin has credentials to sync with (server address and
     * token). Without them no engine is ever started, so the block must say
     * so instead of showing "Loading…" for good (B96).
     */
    private configured: () => boolean,
    /** Open the settings dialog on the plugin's own tab (B96 banner link). */
    private openSettings: () => void,
  ) {
    super(containerEl);
    this.inlineEditor = new InlineTitleEditor({
      engine: this.engine,
      container: this.containerEl,
      updateTask: (id, patch) => this.updateTaskSafe(id, patch),
      render: () => this.render(),
      onCleanup: (fn) => this.onunloadCleanup.push(fn),
    });
    this.menuHost = {
      app: this.app,
      engine: this.engine,
      updateTask: (id, patch) => this.updateTaskSafe(id, patch),
      openInApp: (task) => this.openTaskInApp(task),
      addSubtask: (parent) => this.addSubtaskTo(parent),
    };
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
      const filter = parseFilter(opts.filterSource);
      this.filter = filter;
      this.pinnedToProject = filterPinsProject(this.filter);
    } catch (e: unknown) {
      this.parseError = errorMessage(e);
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
    // The new store's version starts from zero: the memo would compare
    // against a number that means nothing on it.
    this.selection.invalidate();
    this.subscribe();
    this.render();
  }

  onunload() {
    this.unsubscribe?.();
    for (const fn of this.onunloadCleanup) fn();
    this.onunloadCleanup = [];
    // The editor is gone with the DOM. A field left open would postpone every
    // render of a block loaded again on the same instance.
    this.inlineEditor.reset();
  }

  private render() {
    // An inline title editor owns part of this DOM: redrawing now would
    // replace the field and save what is typed so far. Nothing is lost: both
    // ways out of the editor (save and cancel, editTaskTitle) end with a
    // render(), which redraws what was postponed here.
    if (this.inlineEditor.isOpen) return;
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
      el.createDiv({ cls: "opentodo-error", text: tf("render-error")(errorMessage(e)) });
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

    // Nothing on screen yet. With cached tasks the block falls through to the
    // normal render (offline reading and writing, with the banner above the
    // header); without them, "Not connected" (no credentials at all: nothing
    // will ever load, B96), the load error or "loading…" is all there is to
    // draw. Which one is decided by the pure helper (emptyStage), so the rule
    // is unit-tested.
    const stage = emptyStage({
      configured: this.configured(),
      loaded: this.engine.loaded,
      taskCount: this.engine.tasks.size,
      loadError: this.engine.loadError,
    });
    if (stage === "not-connected") {
      // The same red banner as the offline line: the block says why it is
      // empty, where the tasks will appear once the plugin is connected, and
      // its link opens the plugin's own settings tab (there is nothing to
      // retry without credentials: the banner goes away when Connect
      // succeeds).
      this.renderBanner(el, t("not-connected"), "settings");
      return;
    }
    if (stage === "error") {
      const msg = this.engine.loadError ?? "";
      this.renderBanner(
        el,
        isOfflineFailure(msg) ? t("load-error-offline") : tf("load-error")(msg),
      );
      return;
    }
    if (stage === "loading") {
      el.createDiv({ cls: "ot-loading", text: t("loading") });
      return;
    }

    const allTasks = Array.from(this.engine.tasks.values());
    this.subtaskCounts = subtaskCounts(allTasks);
    const matched = this.filterTasks(allTasks);

    // The startup load failed but the disk cache holds the tasks: the block
    // stays usable (reading from the cache, writes queued in the outbox), and
    // the banner above the header says why the connection is missing.
    if (!this.engine.loaded && this.engine.loadError) this.renderBanner(el, t("offline-cache"));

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
      // Not loaded yet (the startup load failed, offline): only a full reload
      // clears the error, a sync exchange would not.
      const run = this.engine.loaded ? this.engine.refresh() : this.engine.retry();
      run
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

  /**
   * Red banner drawn in the block: the load error when there is nothing to
   * show, the offline line when the cached tasks are on screen, the "not
   * connected" line when the plugin has no credentials at all.
   *
   * The action is the link at the end of the sentence: "Retry" for a load
   * that failed (a new attempt can go through), "settings" for the "not
   * connected" line (it opens the plugin's own settings tab, where the
   * address and the token are entered), and none when there is neither.
   */
  private renderBanner(el: HTMLElement, text: string, action: "retry" | "settings" | "none" = "retry") {
    const banner = el.createDiv({ cls: "opentodo-error" });
    banner.createSpan({ text });
    if (action === "none") return;
    // A link at the end of the sentence: the inline flow of the banner puts it
    // right after the text, on the same line when there is room.
    banner.appendText(" ");
    const link = banner.createEl("button", {
      cls: "ot-retry-link",
      text: action === "retry" ? t("retry") : t("open-settings"),
    });
    if (action === "settings") {
      link.addEventListener("click", () => this.openSettings());
      return;
    }
    link.addEventListener("click", () => {
      link.setAttribute("disabled", "true");
      link.setText(t("loading"));
      // retry() notifies listeners on both success and failure, which
      // re-renders this block, so no explicit render() here.
      void this.engine.retry();
    });
  }

  /**
   * Filter + subtask expansion + sort, shared by both render paths. Memoized
   * on the store version and the day: a notification that changed nothing for
   * this block (another block's write, another task's edit) does not re-run
   * the filter.
   */
  private filterTasks(allTasks: Task[]): Task[] {
    return this.selection.select(
      { version: this.engine.version, today: todayStr() },
      () =>
        selectTasks(allTasks, this.filter, this.engine, {
          includeCompleted: this.showCompleted,
          subtasks: this.showSubtasks,
          sortMode: this.sortMode,
          sortDesc: this.sortDesc,
        }),
    );
  }

  private renderTaskList(el: HTMLElement, tasks: Task[]) {
    const page = pageTasks(tasks, {
      limit: this.limit,
      more: this.more,
      visible: this.visibleCount,
    });
    this.visibleCount = page.visible;

    const listEl = el.createDiv({ cls: "ot-task-list" });
    this.renderTaskItems(listEl, page.display);

    if (page.showMore) {
      this.moreButton(el, page.remaining, () => {
        this.visibleCount += page.next;
        this.render();
      });
    }
  }

  /**
   * "Show more (N)" button under a block or a section: the click grows the
   * visible rows by one step and redraws (where the count lives stays with
   * the caller). N is the number of rows still hidden (Page.remaining), so a
   * reader sees how much is left; the click itself adds the step
   * (Page.next), which is the `more` option capped by what is left.
   */
  private moreButton(parent: HTMLElement, remaining: number, grow: () => void) {
    const btn = parent.createEl("button", {
      cls: "ot-more-btn",
      text: tf("show-more")(remaining),
    });
    btn.addEventListener("click", grow);
  }

  private renderWithSections(el: HTMLElement, tasks: Task[]) {
    // One grouping rule with the flat list (see groupBySection): a subtask
    // whose parent did not match the filter is a root of its own here too,
    // instead of disappearing from a sections block.
    //
    // The section of a task follows the filter's own rule (sectionOf): a
    // deleted, archived or foreign section is no section, so no group header
    // names one the `section:` filter would refuse (B90).
    for (const group of groupBySection(
      tasks,
      this.showSubtasks,
      (task) => sectionOf(task, this.engine)?.id ?? null,
    )) {
      this.renderSectionBlock(el, group.sectionId, group.roots, group.children);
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
      // Two projects can have a section of the same name: without a project
      // filter in the block, the header says which project it belongs to.
      const header = sectionHeaderText(
        sectionName,
        this.sectionProjectName(sectionId, tasks),
        this.pinnedToProject,
      );
      wrapper.createDiv({ cls: "ot-section-header", text: header });
    }

    const stored = this.sectionVisibleCounts.get(sectionKey) ?? this.more ?? 0;
    // Paged by rows, subtasks included, like the flat list (B84): `limit` and
    // `more` count the tasks the group draws, not the roots it starts from.
    const paged = pageRows(tasks, subtasksByParent, {
      limit: this.limit,
      more: this.more,
      visible: stored,
    });

    const listEl = wrapper.createDiv({ cls: "ot-task-list" });
    // The group already holds its roots and the subtasks sorted under them
    // (groupBySection calls splitRoots): with `subtasks` off the map is empty
    // and every task is a root.
    this.renderRows(listEl, paged.roots, paged.children);

    if (paged.page.showMore) {
      this.moreButton(wrapper, paged.page.remaining, () => {
        this.sectionVisibleCounts.set(sectionKey, paged.page.visible + paged.page.next);
        this.render();
      });
    }
  }

  /**
   * Project of a section group, for its header: the section's own project, or
   * the project of its first task when the section entity is not in the store.
   */
  private sectionProjectName(sectionId: string | null, tasks: Task[]): string | null {
    if (!sectionId) return null;
    const projectId = this.engine.sections.get(sectionId)?.project_id
      ?? tasks[0]?.project_id
      ?? null;
    return this.engine.getProjectName(projectId);
  }

  private renderTaskItems(listEl: HTMLElement, displayTasks: Task[]) {
    // Same rule as the sections mode (splitRoots): the tasks whose parent is
    // not itself a root of the block stay roots here too.
    const { roots, children } = splitRoots(displayTasks, this.showSubtasks);
    this.renderRows(listEl, roots, children);
  }

  /** Draw the roots of a list, each with its listed subtasks indented under it. */
  private renderRows(listEl: HTMLElement, roots: Task[], childrenOf: Map<string, Task[]>) {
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
  }

  private renderTask(listEl: HTMLElement, task: Task, depth = 0, children?: Task[]) {
    const today = todayStr();
    const state = rowState(task, {
      depth,
      // Listed subtasks (the `subtasks` option) drop the row's bottom border;
      // the metadata line below counts the task's subtasks either way.
      hasChildren: (children?.length ?? 0) > 0,
      today,
    });
    // What the metadata line prints, read once: `hasMetadata` and the drawing
    // itself read the same object, so the line is never empty (R26).
    const meta = metaParts(task, this.engine, {
      subtasks: this.subtaskCounts.get(task.id) ?? null,
      today,
    });

    const row = listEl.createDiv({ cls: "ot-task" });
    row.setAttribute("data-task-id", task.id);
    for (const cls of state.classes) row.addClass(cls);

    const prio = state.priority;
    const color = PRIORITY_CSS_VARS[prio] ?? PRIORITY_CSS_VARS[4];
    const pending = state.pending;
    const queued = state.queued;
    const inlineEdit = this.display().inlineEdit;
    const canEdit = this.display().allowEdit;

    // Checkbox (round, colored by priority) — a static marker in read-only mode
    const checkWrap = row.createDiv({ cls: "ot-check-wrap" });
    const markCls = "ot-check" + (task.completed_at ? " ot-check--done" : "");
    if (canEdit) {
      const checkBtn = checkWrap.createEl("button", { cls: markCls });
      checkBtn.style.setProperty("--ot-prio-color", color);
      // The row's main action needs a name: a screen reader announced
      // "button" and nothing else. The label names the action, and changes
      // with the state, so it says what the next click does.
      checkBtn.setAttribute("aria-label", tf("task-checkbox")(Boolean(task.completed_at)));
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
            noticeForFailure(e, "update-failed");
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
      if (inlineEdit) this.inlineEditor.edit(task);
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
        openQueuedMenu(e, task, this.menuHost);
      });
    } else if (canEdit) {
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openTaskMenu(e, task, this.menuHost);
      });
    }

    // Line 2: metadata
    // The `nometa` block option overrides the global "Task metadata" setting.
    if (hasMetadata(meta) && !this.noMeta && this.display().showMeta) {
      this.renderMeta(body.createDiv({ cls: "ot-meta" }), meta);
    }
  }

  /**
   * One badge of a metadata line: the span (with its class and optional
   * tooltip), an icon and a text. The six badges were the same trio of DOM
   * calls written out six times (R28).
   */
  private metaBadge(
    parent: HTMLElement,
    cls: string,
    text: string,
    icon: string,
    iconCls: string,
    title?: string,
  ): HTMLElement {
    const el = parent.createSpan({ cls, attr: title ? { title } : undefined });
    setIcon(el.createSpan({ cls: iconCls }), icon);
    el.createSpan({ text });
    return el;
  }

  /**
   * The metadata line under a task title: due date, priority, project,
   * recurrence and habit badges, subtask count with its ring, labels. What
   * there is to draw comes from `metaParts` (see tasklist.ts), the same object
   * `hasMetadata` read: the line cannot come out empty (R26).
   */
  private renderMeta(meta: HTMLElement, parts: MetaParts) {
    // Due date
    if (parts.due) {
      const label = formatDueLabel(parts.due.date);
      const dueEl = this.metaBadge(
        meta,
        "ot-due",
        parts.due.time ? `${label} ${parts.due.time}` : label,
        "calendar",
        "ot-due-icon",
      );
      if (parts.overdue) dueEl.addClass("ot-due--overdue");
    }

    // Priority
    const prio = parts.priority;
    if (prio < 4) {
      this.metaBadge(meta, `ot-prio ot-prio--${prio}`, `P${prio}`, "bar-chart-2", "ot-prio-icon");
    }

    // Project
    if (parts.project) {
      this.metaBadge(meta, "ot-project", parts.project, "folder", "ot-project-icon");
    }

    // Recurrence / habit badges (synced data, read-only here)
    if (parts.recurrence) {
      this.metaBadge(
        meta,
        "ot-recurrence",
        t("badge.recurring"),
        "repeat",
        "ot-badge-icon",
        t("badge.recurring"),
      );
    }
    if (parts.habit) {
      this.metaBadge(meta, "ot-habit", t("badge.habit"), "flame", "ot-badge-icon", t("badge.habit"));
    }

    // Subtask count: counted in the account, so it shows on a task whose
    // subtasks are not listed in the block (`subtasks` option off). Its icon
    // is the progress ring, drawn first (see drawSubtaskRing).
    if (parts.subtaskBadge) {
      const subEl = meta.createSpan({ cls: "ot-subtask-count" });
      drawSubtaskRing(subEl.createSpan({ cls: "ot-subtask-icon" }), parts.subtaskProgress ?? 0);
      subEl.createSpan({ text: parts.subtaskBadge });
    }

    // Labels (no icon)
    for (const name of parts.labels) {
      meta.createSpan({ cls: "ot-label", text: name });
    }
  }

  /** Open the task page on the OpenTodo server in a new tab. */
  private openTaskInApp(task: Task) {
    // Opened from the block's own window: a block can live in a detached
    // (popout) window, and window.open would take the tab from the main one.
    const win = this.containerEl.ownerDocument.defaultView ?? window;
    win.open(
      `${this.serverUrl()}/?task=${encodeURIComponent(task.id)}`,
      "_blank",
      "noopener",
    );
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
      noticeForFailure(e, "update-failed");
      return null;
    }
  }

  /** Say that a change was kept in the queue (the server was unreachable). */
  private notifyQueued(outcome: WriteOutcome): void {
    if (outcome === "queued") new Notice(t("change-queued"));
  }

  /**
   * Modal asking for a subtask title, creating it under `parent`.
   * Replaces window.prompt, which is broken in Obsidian mobile webviews.
   */
  private addSubtaskTo(parent: Task) {
    new SubtaskModal(this.app, this.engine, parent).open();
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
        const qa = parseQuickAdd(input.value.trim(), this.engine);
        // Tokens only (#projet1 p2 demain) and nothing left as a title: refuse
        // here rather than posting a nameless task the server rejects with a
        // 400. The quick-capture and subtask dialogs guard the same way.
        if (!qa.title) {
          input.focus();
          return;
        }
        input.disabled = true;

        const filterDefaults = extractDefaults(this.filter, this.engine);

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
