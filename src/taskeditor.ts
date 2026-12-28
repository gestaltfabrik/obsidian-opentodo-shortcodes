import { App, Modal, Notice, setIcon } from "obsidian";
import { t } from "./i18n";
import { dueEquals } from "./dates";
import { parseQuickAdd } from "./quickadd";
import { noticeForFailure } from "./notices";
import { promptCreateToken } from "./tokencreate";
import type { CreatedToken } from "./tokencreate";
import { confirmDeleteTask } from "./deletetask";
import type { SyncEngine, SyncStore } from "./sync";
import type { Task, DueDate, Project, Label } from "./types";

/**
 * Due-date field → resolved date. Empty text clears the date (null) and is
 * told apart from unrecognized text by the caller, also null here.
 */
export function parseDueText(text: string, engine: SyncStore): DueDate | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // Same grammar as the quick-add: "demain 15h30", "dans 3 jours",
  // "15/01/2027", "friday", "2027-01-15 09:00"…
  return parseQuickAdd(trimmed, engine).due;
}

/** Form state of the task editor. */
export interface TaskDraft {
  title: string;
  /** Raw natural-language due date ("demain 15h30", "2027-01-15", or ""). */
  dueText: string;
  priority: number;
  projectId: string | null;
  labels: string[];
  description: string;
}

/**
 * PATCH payload holding only the fields the user actually changed, so an
 * untouched field can't overwrite a concurrent edit from another device.
 */
export function buildTaskPatch(task: Task, draft: TaskDraft, engine: SyncStore): Partial<Task> {
  const patch: Partial<Task> = {};

  // An emptied title is ignored, not sent: the server refuses empty titles.
  const title = draft.title.trim();
  if (title && title !== task.title) patch.title = title;

  const dueText = draft.dueText.trim();
  if (!dueText) {
    if (task.due) patch.due = null;
  } else {
    const due = parseDueText(dueText, engine);
    // Unrecognized text leaves the current due date untouched.
    if (due && !dueEquals(task.due, due)) patch.due = due;
  }

  if (draft.priority !== (task.priority ?? 4)) patch.priority = draft.priority;
  if (draft.projectId !== (task.project_id ?? null)) patch.project_id = draft.projectId;

  const currentLabels = task.labels ?? [];
  const labelsUnchanged = draft.labels.length === currentLabels.length
    && draft.labels.every((id) => currentLabels.includes(id));
  if (!labelsUnchanged) patch.labels = draft.labels;

  if (draft.description !== (task.description ?? "")) patch.description = draft.description;

  return patch;
}

/** Field prefill for an existing due date ("2027-01-15" / "… 15:30"). */
function dueToText(due: DueDate | null): string {
  if (!due) return "";
  return due.time ? `${due.date} ${due.time}` : due.date;
}

/**
 * Plain-text size limit the API puts on a task's `description` (64 KB): a
 * longer PATCH is refused with 400 invalid_input. Counted in UTF-8 bytes, the
 * stricter reading of "64 KB" - a text of 30 000 accented characters already
 * takes more than 64 000 bytes.
 */
export const MAX_DESCRIPTION_BYTES = 64 * 1024;

/** True when the description is longer than the API accepts. */
export function descriptionTooLong(text: string): boolean {
  return new TextEncoder().encode(text).length > MAX_DESCRIPTION_BYTES;
}

/** Option value of the "new project" entry in the project select. */
const NEW_PROJECT = "__new__";

type EditorLabelKey =
  | "editor.title"
  | "editor.due"
  | "editor.project"
  | "editor.labels"
  | "editor.description";

/**
 * Full task editor — title, due date (natural-language, same grammar as the
 * quick-add), priority, project, labels and description in one modal, with
 * the same controls on desktop and mobile (no window.prompt/confirm).
 */
export class TaskEditorModal extends Modal {
  private busy = false;

  constructor(
    app: App,
    private engine: SyncEngine,
    private task: Task,
  ) {
    super(app);
  }

  onOpen() {
    const el = this.contentEl;
    el.addClass("opentodo-editor");
    this.titleEl.setText(t("edit-task"));

    // ── Title ──
    const titleInput = this.field(el, "editor.title").createEl("input", {
      type: "text",
      cls: "opentodo-editor-input",
    });
    titleInput.value = this.task.title;

    // ── Due date (natural language, plus a calendar picker) ──
    const dueBox = this.field(el, "editor.due");
    const dueRow = dueBox.createDiv({ cls: "opentodo-editor-due-row" });
    const dueInput = dueRow.createEl("input", {
      type: "text",
      cls: "opentodo-editor-input",
    });
    dueInput.placeholder = t("editor.due-placeholder");
    dueInput.value = dueToText(this.task.due);
    // Native date field, visually hidden: its picker is the calendar, and
    // the current date is highlighted because we set its value first.
    // Appended to the field box, not to the flex row: as a flex child it
    // took room even when hidden (the box then had a wide empty gap before
    // the calendar button).
    const datePicker = dueBox.createEl("input", {
      type: "date",
      cls: "opentodo-editor-date-input",
      attr: { tabindex: "-1", "aria-hidden": "true" },
    });
    const calBtn = dueRow.createEl("button", {
      type: "button",
      cls: "opentodo-editor-cal-btn",
      attr: { "aria-label": t("editor.pick-date"), title: t("editor.pick-date") },
    });
    setIcon(calBtn, "calendar");
    calBtn.addEventListener("click", () => {
      const due = parseDueText(dueInput.value, this.engine);
      datePicker.value = due?.date ?? "";
      // showPicker() is the clean way in Chromium; click() is the fallback
      // (mobile webviews, older builds). showPicker also throws when the
      // browser refuses to open the picker (NotAllowedError without a user
      // gesture, InvalidStateError on a detached or immutable element): the
      // catch falls back to click() instead of leaving the button dead.
      try {
        if (typeof datePicker.showPicker === "function") datePicker.showPicker();
        else datePicker.click();
      } catch {
        datePicker.click();
      }
    });
    const preview = dueBox.createDiv({ cls: "opentodo-editor-preview" });
    const refreshPreview = () => {
      preview.empty();
      const text = dueInput.value.trim();
      if (!text) return;
      const due = parseDueText(text, this.engine);
      if (due) {
        const label = due.time ? `${due.date} ${due.time}` : due.date;
        preview.createSpan({ cls: "ot-chip ot-chip-due", text: label });
      } else {
        preview.createSpan({ cls: "opentodo-editor-invalid", text: t("editor.due-invalid") });
      }
    };
    dueInput.addEventListener("input", refreshPreview);
    // A date picked in the calendar lands in the text field (keeping a time
    // already typed there), so the natural-language field stays the source.
    datePicker.addEventListener("change", () => {
      if (!datePicker.value) return;
      const due = parseDueText(dueInput.value, this.engine);
      dueInput.value = due?.time ? `${datePicker.value} ${due.time}` : datePicker.value;
      refreshPreview();
    });
    refreshPreview();

    // ── Priority ──
    const prioRow = this.field(el, "priority").createDiv({
      cls: "opentodo-editor-priorities",
    });
    let priority = this.task.priority ?? 4;
    const prioBtns: HTMLButtonElement[] = [];
    for (const p of [1, 2, 3, 4]) {
      const btn = prioRow.createEl("button", {
        cls: `opentodo-editor-prio p${p}`,
        text: `P${p}`,
      });
      btn.addEventListener("click", () => {
        priority = p;
        prioBtns.forEach((b, i) => b.toggleClass("is-on", i + 1 === priority));
      });
      prioBtns.push(btn);
    }
    // Out-of-range priority (server-side change): no button to highlight,
    // and the value is left untouched in the draft (no spurious PATCH).
    prioBtns[priority - 1]?.addClass("is-on");

    // ── Project (archived ones stay selectable: the task may live in one) ──
    // Our own chevron: Obsidian's reset removes the native select arrow, and
    // this select does not carry Obsidian's `dropdown` class.
    const projWrap = this.field(el, "editor.project").createDiv({
      cls: "opentodo-editor-select-wrap",
    });
    const projSelect = projWrap.createEl("select", {
      cls: "opentodo-editor-select",
    });
    const noneOpt = projSelect.createEl("option");
    noneOpt.value = "";
    noneOpt.textContent = t("editor.no-project");
    for (const project of this.projectChoices()) {
      const opt = projSelect.createEl("option");
      opt.value = project.id;
      opt.textContent = project.name;
    }
    // Last entry: ask for a name and create the project (the select cannot
    // hold a text field, so creation goes through the name dialog).
    const newProjOpt = projSelect.createEl("option");
    newProjOpt.value = NEW_PROJECT;
    newProjOpt.textContent = t("editor.new-project");
    projSelect.value = this.task.project_id ?? "";
    projSelect.addEventListener("change", () => {
      if (projSelect.value !== NEW_PROJECT) return;
      // Until the project exists there is nothing to select: fall back to
      // the current value, the dialog selects the new one on success.
      projSelect.value = this.task.project_id ?? "";
      this.promptCreate("#", (created) => {
        const opt = projSelect.createEl("option");
        opt.value = created.id;
        opt.textContent = created.name;
        projSelect.value = created.id;
      });
    });
    const projChevron = projWrap.createSpan({ cls: "opentodo-editor-select-chevron" });
    setIcon(projChevron, "chevron-down");

    // ── Labels (always shown: the row also carries the "new label" chip) ──
    const labelIds = new Set(this.task.labels ?? []);
    const labelRow = this.field(el, "editor.labels").createDiv({
      cls: "opentodo-editor-labels",
    });
    const renderLabels = () => {
      labelRow.empty();
      for (const label of this.labelChoices()) {
        const chip = labelRow.createEl("button", {
          cls: "ot-chip opentodo-editor-chip",
          text: label.name,
        });
        chip.toggleClass("is-on", labelIds.has(label.id));
        chip.addEventListener("click", () => {
          if (labelIds.has(label.id)) {
            labelIds.delete(label.id);
          } else {
            labelIds.add(label.id);
          }
          chip.toggleClass("is-on", labelIds.has(label.id));
        });
      }
      const addChip = labelRow.createEl("button", {
        cls: "ot-chip opentodo-editor-chip opentodo-editor-chip--new",
        text: t("editor.new-label"),
      });
      addChip.addEventListener("click", () => {
        this.promptCreate("@", (created) => {
          labelIds.add(created.id);
          renderLabels();
        });
      });
    };
    renderLabels();

    // ── Description ──
    const descInput = this.field(el, "editor.description").createEl("textarea", {
      cls: "opentodo-editor-textarea",
    });
    descInput.rows = 4;
    descInput.value = this.task.description ?? "";

    // ── Footer ──
    const footer = el.createDiv({ cls: "opentodo-editor-footer" });
    const deleteBtn = footer.createEl("button", {
      type: "button",
      cls: "mod-warning opentodo-editor-delete",
      text: t("delete-task"),
    });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const saveBtn = footer.createEl("button", { cls: "mod-cta", text: t("editor.save") });

    const save = async () => {
      if (this.busy) return;
      // A description over the API's 64 KB is refused with a 400: said here,
      // with the modal still open and the text kept, instead of a failed
      // save. Only a description this edit changed is checked: one already
      // too long (written elsewhere) must not block a title or date change.
      if (
        descInput.value !== (this.task.description ?? "")
        && descriptionTooLong(descInput.value)
      ) {
        new Notice(t("editor.description-too-long"));
        return;
      }
      const draft: TaskDraft = {
        title: titleInput.value,
        dueText: dueInput.value,
        priority,
        projectId: projSelect.value || null,
        labels: [...labelIds],
        description: descInput.value,
      };
      const patch = buildTaskPatch(this.task, draft, this.engine);
      if (Object.keys(patch).length === 0) {
        this.close();
        return;
      }
      this.busy = true;
      saveBtn.setAttribute("disabled", "true");
      deleteBtn.setAttribute("disabled", "true");
      try {
        const outcome = await this.engine.pushUpdateTask(this.task.id, patch);
        // Offline: the change waits in the queue (badge on the row) instead
        // of failing, and the modal closes like on a normal save.
        new Notice(outcome === "queued" ? t("change-queued") : t("task-saved"));
        this.close();
      } catch (e: unknown) {
        // Keep the modal open so the edits aren't lost.
        noticeForFailure(e, "update-failed");
        this.busy = false;
        saveBtn.removeAttribute("disabled");
        deleteBtn.removeAttribute("disabled");
      }
    };

    // Delete goes through the same confirmation modal as the context menu,
    // without darkening the screen: the editor stays visible behind the
    // question, and closes itself once the server has accepted the delete.
    deleteBtn.addEventListener("click", () => {
      confirmDeleteTask(this.app, this.engine, this.task, {
        dimBackground: false,
        onDeleted: () => this.close(),
      });
    });
    cancelBtn.addEventListener("click", () => this.close());
    saveBtn.addEventListener("click", () => void save());
    const saveOnEnter = (input: HTMLInputElement) => {
      input.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void save();
        }
      });
    };
    saveOnEnter(titleInput);
    saveOnEnter(dueInput);

    window.setTimeout(() => {
      titleInput.focus();
      titleInput.select();
    }, 10);
  }

  /** Ask for a name and create that project (#) or label (@). */
  private promptCreate(prefix: "#" | "@", onCreated: (created: CreatedToken) => void): void {
    promptCreateToken(this.app, this.engine, prefix, onCreated);
  }

  /** Label above a control; the control itself is appended by the caller. */
  private field(parent: HTMLElement, key: EditorLabelKey | "priority"): HTMLElement {
    const box = parent.createDiv({ cls: "opentodo-editor-field" });
    box.createDiv({ cls: "opentodo-editor-label", text: t(key) });
    return box;
  }

  private projectChoices(): Project[] {
    return [...this.engine.projects.values()]
      .filter((p) => !p.deleted_at)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private labelChoices(): Label[] {
    return [...this.engine.labels.values()]
      .filter((l) => !l.deleted_at)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
