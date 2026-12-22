import { App, Modal } from "obsidian";
import { t, tf } from "./i18n";
import { noticeForError } from "./notices";

/**
 * Confirmation dialog in a real modal (window.confirm is broken on Obsidian
 * mobile webviews, and a two-item Menu does not read as a question). The
 * action runs on click; if it throws, the modal stays open and the error is
 * shown as a notice, like the other modals of the plugin.
 */
export class ConfirmModal extends Modal {
  private busy = false;

  constructor(
    app: App,
    private opts: {
      title: string;
      /** Label of the action button (e.g. "Delete task"). */
      confirmLabel: string;
      /** Runs on click; throwing keeps the modal open. */
      onConfirm: () => Promise<void>;
    },
  ) {
    super(app);
  }

  onOpen() {
    const el = this.contentEl;
    el.addClass("opentodo-confirm");
    this.titleEl.setText(this.opts.title);

    const footer = el.createDiv({ cls: "opentodo-confirm-footer" });
    const cancelBtn = footer.createEl("button", { cls: "mod-muted", text: t("cancel") });
    const confirmBtn = footer.createEl("button", {
      cls: "mod-warning",
      text: this.opts.confirmLabel,
    });

    const run = async () => {
      if (this.busy) return;
      this.busy = true;
      confirmBtn.setAttribute("disabled", "true");
      cancelBtn.setAttribute("disabled", "true");
      try {
        await this.opts.onConfirm();
        this.close();
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        noticeForError(msg, tf("update-failed")(msg));
        this.busy = false;
        confirmBtn.removeAttribute("disabled");
        cancelBtn.removeAttribute("disabled");
      }
    };

    confirmBtn.addEventListener("click", () => void run());
    cancelBtn.addEventListener("click", () => this.close());
    // Focus on Cancel: a stray Enter must not confirm a destructive action.
    window.setTimeout(() => cancelBtn.focus(), 10);
  }
}
