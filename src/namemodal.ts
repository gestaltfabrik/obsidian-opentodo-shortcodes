import { App, Modal } from "obsidian";
import { t, tf } from "./i18n";
import { nameHasQuote } from "./autocomplete";

/**
 * Why a name cannot be created, or null when it can (trimmed name, `existing`
 * being the names of the same kind already on the server).
 *
 * Two rules: a name holding a double quote is refused, because the quick-add
 * syntax could not write it back (it opens the quoted form), so the project
 * or label would be unusable in a block (B102, the rule `createCandidate`
 * already applied to the popup); and an exact match ignoring case is refused,
 * so a look-alike is not created by mistake. Pure function, unit-tested.
 */
export function nameProblem(
  name: string,
  existing: string[],
): "empty" | "quote" | "duplicate" | null {
  const trimmed = name.trim();
  if (!trimmed) return "empty";
  if (nameHasQuote(trimmed)) return "quote";
  const lower = trimmed.toLowerCase();
  return existing.some((n) => n.toLowerCase() === lower) ? "duplicate" : null;
}

/**
 * One-field modal asking for a name: the "Create a project" and "Create a
 * label" commands. While typing, the existing names of that kind that
 * contain the text are listed; a name the plugin could not use (a double
 * quote, B102) or an exact match ignoring case is refused (`nameProblem`),
 * so a look-alike is not created by mistake.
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
    const existingMatch = (name: string): string | null =>
      this.opts.existing().find((n) => n.toLowerCase() === name.toLowerCase()) ?? null;

    const refresh = () => {
      hints.empty();
      const name = trimmed();
      const problem = nameProblem(name, this.opts.existing());
      okBtn.disabled = problem !== null;
      if (!name) return;
      if (problem === "quote") {
        // Refused here, not only on submit: a name with a double quote cannot
        // be typed back in a block's quick-add field (B102).
        hints.createDiv({ cls: "opentodo-name-exists", text: t("name-modal.quote") });
      } else if (problem === "duplicate") {
        const dup = existingMatch(name) ?? name;
        hints.createDiv({ cls: "opentodo-name-exists", text: tf("name-modal.exists")(dup) });
      }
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
      if (nameProblem(name, this.opts.existing()) !== null) {
        refresh();
        input.focus();
        return;
      }
      this.busy = true;
      okBtn.disabled = true;
      input.disabled = true;
      let ok: boolean;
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
