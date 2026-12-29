import { App, Modal, Notice } from "obsidian";
import { attachAutocomplete, type AutocompleteHandle } from "./autocomplete";
import { autocompleteCreate } from "./tokencreate";
import { t, tf } from "./i18n";
import { parseQuickAdd, type QuickAddResult } from "./quickadd";
import { noticeForFailure } from "./notices";
import type { SyncEngine } from "./sync";
import type { DueDate, Task } from "./types";

export interface SubtaskPlan {
  /** Fields sent with the create request. */
  projectId: string | null;
  due: DueDate | null;
  labels: string[];
  /** Priority typed in the title (`p1`-`p4`), or null when there is none. */
  priority: number | null;
  /**
   * Id of a project the typed title named that cannot be honoured: the
   * server refuses a subtask outside its parent's project (`parent must be
   * in the same project`, docs/opentodo-api.txt). null when there is none.
   */
  ignoredProject: string | null;
}

/**
 * What a subtask takes from its parent: the project (always, whatever the
 * title says), its due date unless the title gives one (a subtask with no
 * date would drop out of date-filtered blocks such as "due = today"), and
 * the @labels and priority typed in the title.
 */
export function subtaskDefaults(qa: QuickAddResult, parent: Task): SubtaskPlan {
  return {
    projectId: parent.project_id,
    due: qa.due ?? parent.due,
    labels: qa.labels,
    priority: qa.priority,
    ignoredProject:
      qa.projectId !== null && qa.projectId !== parent.project_id ? qa.projectId : null,
  };
}

/**
 * Modal asking for a subtask title and creating it under `parent`
 * (replaces window.prompt, which is broken in Obsidian mobile webviews).
 * The title accepts the same quick-add syntax as task creation:
 * @label #project p1 p2 demain…
 */
export class SubtaskModal extends Modal {
  private busy = false;
  private autocomplete: AutocompleteHandle | null = null;

  constructor(
    app: App,
    private engine: SyncEngine,
    private parent: Task,
  ) {
    super(app);
  }

  onOpen() {
    const el = this.contentEl;
    // A one-field dialog: Obsidian's 560px box is far too wide for it
    // (same reasoning as the confirmation modal).
    this.modalEl.addClass("opentodo-subtask-modal");
    this.titleEl.setText(t("subtask-of").replace("{title}", this.parent.title));

    const input = el.createEl("input", {
      type: "text",
      cls: "opentodo-subtask-input",
      placeholder: t("subtask-placeholder"),
    });

    const footer = el.createDiv({ cls: "opentodo-subtask-footer" });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const okBtn = footer.createEl("button", { cls: "mod-cta", text: t("create") });

    const create = async () => {
      // Enter + click (or two Enter presses) must not create the subtask twice.
      if (this.busy) return;
      const raw = input.value.trim();
      if (!raw) return this.close();
      // Same quick-add syntax as task creation: @label #project p1 p2 demain…
      const qa = parseQuickAdd(raw, this.engine);
      if (!qa.title) {
        // Tokens only (#projet p2 demain): nothing left as a title. Refused in
        // place, as the block's own field and the quick-capture dialog do
        // (this used to close the dialog without a word: the modal quietly
        // vanished and nothing was created).
        input.focus();
        return;
      }
      this.busy = true;
      input.disabled = true;
      okBtn.setAttribute("disabled", "true");
      try {
        const plan = subtaskDefaults(qa, this.parent);
        const created = await this.engine.pushCreateSubtask(this.parent.id, qa.title, {
          projectId: plan.projectId,
          due: plan.due,
          labels: plan.labels,
          priority: plan.priority,
        });
        if (plan.ignoredProject) {
          // A subtask stays in its parent's project: say so rather than let
          // the typed #project vanish without a word.
          const name = this.engine.getProjectName(plan.ignoredProject) ?? plan.ignoredProject;
          new Notice(t("subtask-project-ignored").replace("{name}", name));
        }
        new Notice(created.pending ? tf("task-queued")(created.title) : tf("task-created")(qa.title));
        this.close();
      } catch (e: unknown) {
        noticeForFailure(e, "create-failed");
        this.busy = false;
        input.disabled = false;
        okBtn.removeAttribute("disabled");
        input.focus();
      }
    };

    // Labels only: a `#project` token cannot be honoured here (a subtask
    // stays in its parent's project), so the popup does not offer one.
    this.autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: autocompleteCreate(this.engine),
      prefixes: ["@"],
    });

    input.addEventListener("keydown", (e: KeyboardEvent) => {
      // Enter/Tab/Escape belong to the popup while it is open.
      if (this.autocomplete?.isOpen() || this.autocomplete?.isBusy()) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void create();
      } else if (e.key === "Escape") {
        this.close();
      }
    });
    okBtn.addEventListener("click", () => void create());
    cancelBtn.addEventListener("click", () => this.close());
    window.setTimeout(() => input.focus(), 10);
  }

  onClose() {
    this.autocomplete?.destroy();
    this.autocomplete = null;
  }
}
