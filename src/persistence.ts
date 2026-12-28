import type { PluginSettings, PluginState, SyncCache } from "./types";
import { dataJsonPayload, mergeCacheSnapshot } from "./pluginstate";

/**
 * Persistence of the two files the plugin writes.
 *
 * data.json (Obsidian's own saveData) holds the settings: small, rewritten on
 * every toggle. state.json (written through the vault adapter, in the plugin
 * folder) holds the sync cursor, the disk cache and the offline outbox: large,
 * rewritten on every sync exchange. See pluginstate.ts for the split and the
 * upgrade rules.
 *
 * This module owns what used to live in main.ts and went wrong there (B25,
 * B40, B41, B42): the debounces, the "same content is not rewritten" guards
 * and the order of the writes.
 *
 * Invariants:
 *
 * - one write in flight at a time; a request made meanwhile is remembered as
 *   a dirty flag and written when the loop comes back (the content is read at
 *   write time, so the last value wins and intermediate ones are never
 *   written);
 * - a file whose content did not change is not rewritten: every write inside
 *   `.obsidian/` makes Obsidian fire a vault "raw" event, which Obsidian Sync
 *   turns into a sync request;
 * - `lastStateJson` non-null means "state.json holds the state": it is armed
 *   when the file was read successfully at startup or written since. While it
 *   is null, data.json still carries a copy of the state (see dataJsonPayload).
 *   One value for both facts, so the two cannot disagree.
 *
 * Pure module (no Obsidian import): main.ts gives the file access, the tests
 * give a fake one.
 */

const SETTINGS_DEBOUNCE_MS = 400;
const STATE_DEBOUNCE_MS = 400;
const CACHE_SNAPSHOT_MS = 2000;

/** File access, as the plugin can do it. */
export interface PersistenceFiles {
  /** Path of state.json in the plugin folder; null when the folder is unknown. */
  statePath(): string | null;
  /** data.json, through Obsidian's saveData. */
  writeData(payload: Record<string, unknown>): Promise<void>;
  /** Text of a file, or null when it does not exist. */
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

/** What to write, read when the write runs (never captured at request time). */
export interface PersistenceView {
  settings(): PluginSettings;
  state(): PluginState;
  /**
   * Cache snapshot to fold into the state, or null when there is none (no
   * engine yet) or nothing must be written back (credentials cleared).
   */
  snapshot(): { cache: SyncCache; authoritative: boolean } | null;
}

export class PluginPersistence {
  private settingsTimer: number | null = null;
  private stateTimer: number | null = null;
  private cacheTimer: number | null = null;

  /** Last content written to data.json / state.json (see the header). */
  private lastDataJson: string | null = null;
  private lastStateJson: string | null = null;

  /** Written files asked for and not written yet (see the write loop). */
  private settingsDirty = false;
  private stateDirty = false;
  /** The running write loop, or null when nothing is in flight. */
  private loop: Promise<void> | null = null;

  constructor(
    private files: PersistenceFiles,
    private view: PersistenceView,
  ) {}

  /**
   * Read state.json back. A missing file answers null; an unreadable one is
   * set aside as `.corrupt.json` for a look and answers null, so startup
   * falls back on what data.json still carries instead of overwriting the
   * only copy on the next write.
   */
  async readState(): Promise<Partial<PluginState> | null> {
    const path = this.files.statePath();
    if (!path) return null;
    try {
      const text = await this.files.readText(path);
      if (text === null) return null;
      return JSON.parse(text) as Partial<PluginState>;
    } catch (e) {
      console.error("OpenTodo Shortcodes: could not read state.json", e);
      try {
        await this.files.rename(path, path.replace(/\.json$/, ".corrupt.json"));
      } catch (renameError) {
        console.error("OpenTodo Shortcodes: could not set state.json aside", renameError);
      }
      return null;
    }
  }

  /**
   * The state.json just read holds this state: arm `lastStateJson`, so that
   * data.json stops carrying a copy of the state and a save with no change
   * does not rewrite the file.
   */
  markStateRead(state: PluginState): void {
    this.lastStateJson = JSON.stringify(state);
  }

  /**
   * Debounced data.json write for text inputs: onChange fires on every
   * keystroke, and writing per character is wasteful.
   */
  scheduleSettings(): void {
    if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
    this.settingsTimer = window.setTimeout(() => {
      this.settingsTimer = null;
      void this.saveSettings();
    }, SETTINGS_DEBOUNCE_MS);
  }

  /** Debounced state.json write (cursor, outbox). */
  scheduleState(): void {
    if (this.stateTimer !== null) window.clearTimeout(this.stateTimer);
    this.stateTimer = window.setTimeout(() => {
      this.stateTimer = null;
      void this.saveState();
    }, STATE_DEBOUNCE_MS);
  }

  /**
   * A fresh snapshot of the synced data arrived: fold it into the state once
   * the burst of ops settles, then save. One timer is enough - the snapshot
   * is read when the timer fires, so a burst coalesces into its last value.
   */
  scheduleCacheSnapshot(): void {
    if (this.cacheTimer !== null) return;
    this.cacheTimer = window.setTimeout(() => {
      this.cacheTimer = null;
      this.mergeSnapshot();
      void this.saveState();
    }, CACHE_SNAPSHOT_MS);
  }

  /**
   * Drop every pending timer without writing. Used when the credentials are
   * cleared: what the timers would write belongs to an account we just left.
   */
  cancelPending(): void {
    if (this.settingsTimer !== null) window.clearTimeout(this.settingsTimer);
    if (this.stateTimer !== null) window.clearTimeout(this.stateTimer);
    if (this.cacheTimer !== null) window.clearTimeout(this.cacheTimer);
    this.settingsTimer = null;
    this.stateTimer = null;
    this.cacheTimer = null;
  }

  /**
   * Write data.json now. The promise settles when the write is over: written,
   * skipped (same content), or failed (logged).
   */
  saveSettings(): Promise<void> {
    if (this.settingsTimer !== null) {
      window.clearTimeout(this.settingsTimer);
      this.settingsTimer = null;
    }
    this.settingsDirty = true;
    return this.run();
  }

  /**
   * Write state.json now. A pending cache snapshot is merged first, so the
   * latest data reaches the disk even when this save comes from a quit.
   */
  saveState(): Promise<void> {
    if (this.stateTimer !== null) {
      window.clearTimeout(this.stateTimer);
      this.stateTimer = null;
    }
    if (this.cacheTimer !== null) {
      window.clearTimeout(this.cacheTimer);
      this.cacheTimer = null;
      this.mergeSnapshot();
    }
    this.stateDirty = true;
    return this.run();
  }

  /**
   * The write loop: one write in flight at a time, the dirty flags saying
   * what is left to write. The content is read here, not when the write was
   * asked for, so a burst of changes ends with the last value on disk.
   */
  private run(): Promise<void> {
    if (this.loop) return this.loop;
    this.loop = (async () => {
      try {
        while (this.settingsDirty || this.stateDirty) {
          if (this.settingsDirty) {
            this.settingsDirty = false;
            await this.writeSettings();
          }
          if (this.stateDirty) {
            this.stateDirty = false;
            await this.writeState();
          }
        }
      } finally {
        this.loop = null;
      }
    })();
    return this.loop;
  }

  private async writeSettings(): Promise<void> {
    const payload = dataJsonPayload(
      this.view.settings(),
      this.view.state(),
      this.lastStateJson !== null,
    );
    const json = JSON.stringify(payload);
    if (json === this.lastDataJson) return;
    try {
      await this.files.writeData(payload);
      // Marked after the write: a disk that refuses the write must not leave
      // the content recorded as saved (the same content would then be skipped
      // for good), and a rejection used to escape unhandled from every
      // `void saveSettings()` caller.
      this.lastDataJson = json;
    } catch (e) {
      console.error("OpenTodo Shortcodes: could not write data.json", e);
    }
  }

  private async writeState(): Promise<void> {
    const path = this.files.statePath();
    if (!path) return;
    const json = JSON.stringify(this.view.state());
    if (json === this.lastStateJson) return;
    try {
      await this.files.writeText(path, json);
      this.lastStateJson = json;
    } catch (e) {
      console.error("OpenTodo Shortcodes: could not write state.json", e);
    }
  }

  /** Fold the pending cache snapshot into the state (guarded, see mergeCacheSnapshot). */
  private mergeSnapshot(): void {
    const snap = this.view.snapshot();
    if (!snap) return;
    const state = this.view.state();
    state.cache = mergeCacheSnapshot(state.cache, snap.cache, snap.authoritative);
  }
}
