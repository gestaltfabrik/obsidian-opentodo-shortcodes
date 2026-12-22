import { App, Modal } from "obsidian";
import { t, tf } from "./i18n";

/**
 * One-field modal asking for a name: the "Create a project" and "Create a
 * label" commands. While typing, the existing names of that kind that
 * contain the text are listed, and an exact match (ignoring case) is
 * refused, so a look-alike is not created by mistake.
 */
export class NameModal extends Modal {
  private busy = false;

  constructor(
    app: App,
    private opts: {
      title: string;
      placeholder: string;
      /** Existing names of the same kind, sorted, live ones only. */
      existing: () => string[];
      /** Called with the trimmed name; return true to close the modal. */
      onSubmit: (name: string) => Promise<boolean>;
    },
  ) {
    super(app);
  }

  onOpen() {
    const el = this.contentEl;
    el.addClass("opentodo-name-modal");
    this.titleEl.setText(this.opts.title);

    const input = el.createEl("input", { type: "text", cls: "opentodo-name-input" });
    input.placeholder = this.opts.placeholder;

    const hints = el.createDiv({ cls: "opentodo-name-hints" });
    el.createDiv({ cls: "opentodo-quickadd-hint", text: t("name-modal.hint") });

    const footer = el.createDiv({ cls: "opentodo-name-footer" });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const okBtn = footer.createEl("button", { cls: "mod-cta", text: t("create") });

    const trimmed = () => input.value.trim();

    /** The existing name that already is what was typed, ignoring case. */
    const duplicate = (): string | null => {
      const name = trimmed().toLowerCase();
      if (!name) return null;
      return this.opts.existing().find((n) => n.toLowerCase() === name) ?? null;
    };

    const refresh = () => {
      hints.empty();
      const name = trimmed();
      okBtn.disabled = name.length === 0;
      if (!name) return;
      const dup = duplicate();
      if (dup) hints.createDiv({ cls: "opentodo-name-exists", text: tf("name-modal.exists")(dup) });
      const lower = name.toLowerCase();
      const matches = this.opts.existing().filter((n) => n.toLowerCase().includes(lower));
      if (matches.length > 0) {
        hints.createDiv({
          cls: "opentodo-name-suggestions",
          text: tf("name-modal.existing")(matches.slice(0, 6).join(", ")),
        });
      }
    };

    const submit = async () => {
      if (this.busy) return;
      const name = trimmed();
      if (!name) return;
      if (duplicate()) {
        refresh();
        input.focus();
        return;
      }
      this.busy = true;
      okBtn.disabled = true;
      input.disabled = true;
      let ok = false;
      try {
        ok = await this.opts.onSubmit(name);
      } finally {
        // A rejected submit must not leave the field and the button stuck.
        this.busy = false;
        input.disabled = false;
        okBtn.disabled = false;
      }
      if (ok) this.close();
      else input.focus();
    };

    input.addEventListener("input", refresh);
    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      } else if (e.key === "Escape") {
        this.close();
      }
    });
    okBtn.addEventListener("click", () => void submit());
    cancelBtn.addEventListener("click", () => this.close());
    refresh();
    window.setTimeout(() => input.focus(), 10);
  }
}
