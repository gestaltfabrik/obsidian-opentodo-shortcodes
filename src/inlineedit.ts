import type { Task } from "./types";
import type { SyncEngine, WriteOutcome } from "./sync";
import { t } from "./i18n";
import { Notice } from "obsidian";
import { parseQuickAdd, buildQuickAddPatch } from "./quickadd";
import { attachAutocomplete } from "./autocomplete";
import { autocompleteCreate } from "./tokencreate";

/**
 * The inline title editor of one block, out of the renderer (R29).
 *
 * Clicking a task title replaces it with a field: Enter saves, Escape
 * cancels, leaving the field saves. One editor per block, and while it is
 * open the block must not redraw (the field would go with the DOM): the
 * renderer asks `isOpen` before its render and `commitOpen` before editing
 * another row.
 */

/** What the editor needs from the block it lives in. */
export interface InlineEditHost {
  engine: SyncEngine;
  /** The block's root element: the title is looked up inside it. */
  container: HTMLElement;
  /** PATCH a task (queueing it offline), with the error and queue notices. */
  updateTask(id: string, patch: Partial<Task>): Promise<WriteOutcome | null>;
  /** Redraw the block (after a save or a cancel). */
  render(): void;
  /** Register something to tear down at unload (the autocomplete popup). */
  onCleanup(fn: () => void): void;
}

export class InlineTitleEditor {
  /**
   * The editor open in this block, if any: one at a time. A single boolean
   * was not enough - two rows could each replace their title with a field,
   * and the pending save of the first redrew the block and wiped the second
   * with what had been typed in it (B22).
   */
  private open: { taskId: string; commit: (leaving: boolean) => boolean } | null = null;

  constructor(private host: InlineEditHost) {}

  /** True while a field is in place: the block postpones its renders. */
  get isOpen(): boolean {
    return this.open !== null;
  }

  /** The editor is gone with the DOM (the block unloaded). */
  reset(): void {
    this.open = null;
  }

  /**
   * Commit the open editor before editing another row. Returns false when the
   * commit was deferred (a "+ Create" POST is in flight): the caller must
   * leave the DOM alone.
   */
  commitOpen(): boolean {
    if (!this.open) return true;
    return this.open.commit(true);
  }

  /** Replaces the row's title with an input, Enter saves. */
  edit(task: Task): void {
    // One editor per block: clicking the title of another task commits the
    // open one instead of stacking a second field. The click is ignored
    // while a "+ Create" from the popup is in flight (the token is not
    // resolved yet: saving now would store it half-typed); an open popup is
    // simply dismissed, the user is leaving the field. The commit runs
    // before the lookup below: committing nothing to change redraws the
    // block right away, so the title element must be read after it.
    if (this.open) {
      if (this.open.taskId === task.id) return;
      if (!this.commitOpen()) return;
    }

    const container = this.host.container;
    const titleEl = container.querySelector<HTMLElement>(
      `[data-task-id="${CSS.escape(task.id)}"] .ot-title`,
    );
    if (!titleEl) return;

    const input = container.ownerDocument.body.createEl("input", {
      type: "text",
      cls: "ot-title-input",
    });
    input.value = task.title;
    titleEl.replaceWith(input);
    input.focus();
    input.select();

    // Renders are postponed while the editor is open (see InlineTitleEditor
    // isOpen): a store notification - a poll, or the project/label the user
    // is creating from the popup - must not replace the field mid-edit.
    const autocomplete = attachAutocomplete(input, this.host.engine, {
      onCreate: autocompleteCreate(this.host.engine),
    });
    this.host.onCleanup(() => autocomplete.destroy());

    let settled = false; // guards against double save (Enter + blur) and
    // against blur fired by DOM removal after Escape cancel

    /** Only the editor that is still the block's own may clear the state. */
    const release = () => {
      if (this.open?.taskId === task.id) this.open = null;
    };

    const save = async () => {
      if (settled) return;
      settled = true;
      release();
      autocomplete.destroy();
      const raw = input.value.trim();
      // Compare the *fields* the text resolves to, not the raw string: a
      // title that already carries "@label"/"#project" is unchanged when
      // the name is picked from the popup, yet the label and project must
      // still be attached. Unrecognized text stays in the title.
      const patch = raw ? buildQuickAddPatch(task, parseQuickAdd(raw, this.host.engine)) : {};
      if (Object.keys(patch).length > 0) {
        const outcome = await this.host.updateTask(task.id, patch);
        // Queued offline: the update already said the change is waiting.
        if (outcome === "sent") new Notice(t("title-saved"));
      }
      // Redraw (the update notified the store already, but a failed PATCH
      // does not: this also restores the row in that case).
      this.host.render();
    };

    const cancel = () => {
      if (settled) return;
      settled = true;
      release();
      autocomplete.destroy();
      this.host.render();
    };

    /**
     * End the edit: save, unless the autocomplete still owns the field. A
     * "+ Create" POST defers it in every case (the token is not resolved
     * yet); an open popup only defers it when the field was left by a blur,
     * where the popup closes on its own within the delay (`leaving` marks
     * the click on another task, which dismisses the popup for good).
     * Returns false when the commit was deferred (the caller must leave the
     * editor alone), true when it ran or had already run.
     */
    const commit = (leaving = false): boolean => {
      if (settled) return true;
      if (autocomplete.isBusy()) return false;
      if (!leaving && autocomplete.isOpen()) return false;
      void save();
      return true;
    };

    this.open = { taskId: task.id, commit };

    input.addEventListener("keydown", (e: KeyboardEvent) => {
      if (autocomplete.isOpen() || autocomplete.isBusy()) return;
      if (e.key === "Enter") {
        input.disabled = true;
        void save();
      } else if (e.key === "Escape") {
        cancel();
      }
    });
    input.addEventListener("blur", () => {
      // A click on a suggestion keeps the focus in the field (the popup
      // prevents the focus change) and a "+ Create" runs a POST before
      // completing the token: give both the time to land before deciding
      // that the editor was really left.
      window.setTimeout(() => {
        if (settled) return;
        if (input.ownerDocument.activeElement === input) return;
        commit();
      }, 250);
    });
  }
}
