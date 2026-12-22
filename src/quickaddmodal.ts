import { Modal, App } from "obsidian";
import { t } from "./i18n";
import { parseQuickAdd } from "./quickadd";
import { attachAutocomplete } from "./autocomplete";
import { createTokenEntity } from "./tokencreate";
import type { AutocompleteHandle } from "./autocomplete";
import type { SyncEngine } from "./sync";
import type { Task, DueDate } from "./types";

/**
 * Quick-capture modal: a single text field that parses OpenTodo's
 * quick-add syntax (@label, #project, p1-p4, dates…) and creates the
 * task right away — no project, no due date unless typed. Available
 * from anywhere in Obsidian (hotkey-assignable), unlike the block
 * input which requires being in a note with a block.
 */
export class QuickAddModal extends Modal {
  private busy = false;
  private autocomplete: AutocompleteHandle | null = null;

  constructor(
    app: App,
    private engine: SyncEngine,
    private onCreateTask: (title: string, defaults: { projectId: string | null; due: DueDate | null; sourcePath?: string }, labels?: string[], priority?: number | null) => Promise<Task | null>,
    private sourcePath: string | null,
  ) {
    super(app);
  }

  onOpen() {
    this.contentEl.addClass("opentodo-quickadd");
    this.titleEl.setText(t("quickadd.title"));

    const input = this.contentEl.createEl("input", {
      type: "text",
      cls: "opentodo-quickadd-input",
    });
    input.placeholder = t("quickadd.placeholder");

    const preview = this.contentEl.createDiv({ cls: "opentodo-quickadd-preview" });

    const hint = this.contentEl.createDiv({ cls: "opentodo-quickadd-hint" });
    hint.setText(t("quickadd.hint"));

    input.addEventListener("input", () => this.updatePreview(preview, input.value));
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      // Enter/Tab/Escape go to the autocomplete popup first while
      // it is open; stopPropagation there already shields us, this is
      // the belt to that suspenders.
      if (this.autocomplete?.isOpen() || this.autocomplete?.isBusy()) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void this.submit(input);
      } else if (e.key === "Escape") {
        this.close();
      }
    });

    this.autocomplete = attachAutocomplete(input, this.engine, {
      onCreate: (prefix, name) => createTokenEntity(this.engine, prefix, name),
    });

    window.setTimeout(() => input.focus(), 10);
  }

  onClose() {
    this.autocomplete?.destroy();
    this.autocomplete = null;
  }

  private updatePreview(preview: HTMLElement, raw: string) {
    preview.empty();
    const text = raw.trim();
    if (!text) {
      preview.addClass("is-empty");
      return;
    }
    preview.removeClass("is-empty");
    const qa = parseQuickAdd(text, this.engine);
    const chips: Array<{ cls: string; text: string }> = [];
    if (qa.projectId) {
      const name = this.engine.getProjectName(qa.projectId);
      if (name) chips.push({ cls: "ot-chip-project", text: "#" + name });
    }
    if (qa.labels.length > 0) {
      for (const lid of qa.labels) {
        const name = this.engine.getLabelName(lid);
        if (name) chips.push({ cls: "ot-chip-label", text: "@" + name });
      }
    }
    if (qa.priority != null) chips.push({ cls: `ot-chip-prio p${qa.priority}`, text: `p${qa.priority}` });
    if (qa.due) {
      const due = qa.due.date + (qa.due.time ? " " + qa.due.time : "");
      chips.push({ cls: "ot-chip-due", text: due });
    }
    if (chips.length === 0) {
      preview.createSpan({ cls: "opentodo-quickadd-noparse", text: t("quickadd.inbox") });
    } else {
      chips.forEach((c) => preview.createSpan({ cls: "ot-chip " + c.cls, text: c.text }));
    }
  }

  private async submit(input: HTMLInputElement) {
    if (this.busy) return;
    const text = input.value.trim();
    if (!text) return;
    // Tokens only (#Villa p1 demain) with nothing left as a title →
    // refuse rather than sending a nameless task to the server.
    if (!parseQuickAdd(text, this.engine).title) {
      input.focus();
      return;
    }
    this.busy = true;
    input.disabled = true;

    const qa = parseQuickAdd(text, this.engine);
    const created = await this.onCreateTask(
      qa.title,
      {
        projectId: qa.projectId,
        due: qa.due,
        sourcePath: this.sourcePath ?? undefined,
      },
      qa.labels,
      qa.priority,
    );

    this.busy = false;
    input.disabled = false;
    if (created) {
      input.value = "";
      this.close();
    } else {
      // Keep the modal open on failure so the text isn't lost;
      // the error notice already explains what went wrong.
      input.focus();
    }
  }
}
