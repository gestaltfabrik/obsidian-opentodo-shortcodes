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
 * `onDeleted` runs once the server has accepted the delete, so the editor
 * modal can close itself.
 */
export function confirmDeleteTask(
  app: App,
  engine: SyncEngine,
  task: Task,
  onDeleted?: () => void,
): void {
  new ConfirmModal(app, {
    title: tf("delete-confirm")(task.title),
    confirmLabel: t("delete-task"),
    onConfirm: async () => {
      await engine.pushDeleteTask(task.id);
      new Notice(t("task-deleted"));
      onDeleted?.();
    },
  }).open();
}
