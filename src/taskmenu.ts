import { Menu, Notice } from "obsidian";
import type { App } from "obsidian";
import type { Task } from "./types";
import type { SyncEngine, WriteOutcome } from "./sync";
import { t, tf } from "./i18n";
import { todayStr, addDays } from "./dates";
import { quickDuePatch } from "./quickadd";
import { TaskEditorModal } from "./taskeditor";
import { confirmDeleteTask } from "./deletetask";

/**
 * Context menus of a task row, out of the renderer (R29): the block hands
 * over what the menus need from it, the menus only build their items.
 */

/** Labels the context menu offers for the quick due dates. */
type QuickDueKey = "due-today" | "due-tomorrow" | "due-next-week";

/**
 * Quick due-date entries of the task menu: the label key, its icon, and the
 * number of days from today the new date lands on. The fourth entry (clear
 * the date) is separate: it only shows on a task that has one.
 */
const QUICK_DUE: Array<{ key: QuickDueKey; icon: string; offset: number }> = [
  { key: "due-today", icon: "calendar-check", offset: 0 },
  { key: "due-tomorrow", icon: "calendar-plus", offset: 1 },
  { key: "due-next-week", icon: "calendar-clock", offset: 7 },
];

/** What the menus need from the block that opens them. */
export interface MenuHost {
  app: App;
  engine: SyncEngine;
  /** PATCH a task (queueing it offline), with the error and queue notices. */
  updateTask(id: string, patch: Partial<Task>): Promise<WriteOutcome | null>;
  /** Open the task's page on the server. */
  openInApp(task: Task): void;
  /** Ask for a subtask title and create the task under this one. */
  addSubtask(parent: Task): void;
}

/**
 * Context menu of a queued creation: it has no server id yet, so there is
 * no server task to edit or open - only dropping it from the queue (a
 * mistaken entry). The edits queued behind the creation go with it.
 */
export function openQueuedMenu(evt: MouseEvent, task: Task, host: MenuHost): void {
  const menu = new Menu();
  menu.addItem((item) =>
    item.setTitle(t("queue.remove")).setIcon("trash").onClick(() => {
      host.engine.dropOutboxItem(task.id);
      new Notice(tf("queue.removed")(task.title));
    }),
  );
  menu.showAtMouseEvent(evt);
}

/** Context menu: quick date/priority edits, title, subtask, delete. */
export function openTaskMenu(evt: MouseEvent, task: Task, host: MenuHost): void {
  const menu = new Menu();

  // Quick due-date actions (today, tomorrow, next week): one item per entry
  // of the table above, the date being today plus the entry's offset. The
  // patch keeps the time of a task already due that day (B100).
  for (const { key, icon, offset } of QUICK_DUE) {
    menu.addItem((item) =>
      item.setTitle(t(key)).setIcon(icon).onClick(async () => {
        const patch = quickDuePatch(task, addDays(todayStr(), offset));
        if (!patch) return;
        await host.updateTask(task.id, patch);
      }),
    );
  }
  if (task.due) {
    menu.addItem((item) =>
      item.setTitle(t("clear-due")).setIcon("calendar-x").onClick(async () => {
        await host.updateTask(task.id, { due: null });
      }),
    );
  }

  menu.addSeparator();

  // Priorities (flat list — Obsidian Menu has no submenus)
  for (const p of [1, 2, 3, 4]) {
    menu.addItem((item) =>
      item.setTitle(`${t("priority")} P${p}`).onClick(async () => {
        await host.updateTask(task.id, { priority: p });
      }),
    );
  }

  menu.addSeparator();

  // Labels live in the task editor modal now (the menu no longer carries
  // the toggle list), and "Edit title" is gone too: clicking the title is
  // the inline edit, and the menu only exists while editing is allowed.
  menu.addItem((item) =>
    item.setTitle(t("edit-task")).setIcon("square-pen").onClick(() => {
      new TaskEditorModal(host.app, host.engine, task).open();
    }),
  );

  // The link to the server used to be an icon on the title row; it lives
  // in the menu now (the row stays clean). A queued creation never reaches
  // this menu: it only has the reduced one (openQueuedMenu), without a
  // server id to link to.
  menu.addItem((item) =>
    item.setTitle(t("view-on-server")).setIcon("external-link").onClick(() => {
      host.openInApp(task);
    }),
  );

  menu.addItem((item) =>
    item.setTitle(t("add-subtask")).setIcon("git-branch").onClick(() => {
      host.addSubtask(task);
    }),
  );

  menu.addItem((item) =>
    item
      .setTitle(t("delete-task"))
      .setIcon("trash-2")
      .onClick(() => {
        // A real modal asks the question; the old two-item Menu did not
        // read as a confirmation.
        confirmDeleteTask(host.app, host.engine, task);
      }),
  );

  menu.showAtMouseEvent(evt);
}
