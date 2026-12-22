import type { App } from "obsidian";
import { Notice } from "obsidian";
import { ConfirmModal } from "./confirmmodal";
import { t, tf } from "./i18n";
import type { SyncEngine } from "./sync";
import type { Task } from "./types";

/**
 * Ask for confirmation in a modal, then delete the task on the server.
 * Shared by the context menu entry and the editor modal button so both paths
 * behave the same (same question, same notice, same error handling).
 *
 * `onDeleted` runs once the server has accepted the delete (the editor modal
 * closes itself with it). `dimBackground: false` keeps the modal that opened
 * the dialog visible behind it - used by the editor, whose own dimmed overlay
 * would otherwise cover it and make it look closed.
 */
export function confirmDeleteTask(
  app: App,
  engine: SyncEngine,
  task: Task,
  opts: { onDeleted?: () => void; dimBackground?: boolean } = {},
): void {
  new ConfirmModal(app, {
    title: tf("delete-confirm")(task.title),
    confirmLabel: t("delete-task"),
    dimBackground: opts.dimBackground,
    onConfirm: async () => {
      // Offline, the deletion waits in the queue: the row is gone from the
      // blocks right away and the delete is replayed with the rest.
      const outcome = await engine.pushDeleteTask(task.id);
      new Notice(outcome === "queued" ? t("change-queued") : t("task-deleted"));
      opts.onDeleted?.();
    },
  }).open();
}
