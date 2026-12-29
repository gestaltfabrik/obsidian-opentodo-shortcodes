import type { PluginSettings, PluginState, SyncCache } from "./types";
import { DEFAULT_SETTINGS, DEFAULT_STATE } from "./types";
import { normalizeOutbox } from "./outbox";

/**
 * Settings and state, split in two files.
 *
 * data.json (Obsidian's own saveData) holds the settings: small, rewritten on
 * every toggle. state.json (written through the vault adapter, in the plugin
 * folder) holds the sync cursor, the disk cache and the offline outbox: large,
 * rewritten on every sync exchange. They used to share data.json, so toggling
 * a setting rewrote the whole cache.
 *
 * Pure module (no Obsidian import) so the load and upgrade rules can be
 * unit-tested: this is the only code that decides what a data.json written by
 * an earlier version means.
 */

/** Keys the state used to share with the settings in data.json. */
export const LEGACY_STATE_KEYS = [
  "syncCursor",
  "syncGeneration",
  "deviceId",
  "cache",
  "outbox",
] as const;

export interface LoadedPluginData {
  settings: PluginSettings;
  state: PluginState;
  /**
   * state.json is missing: an upgrade (the state then came from data.json) or
   * a first run. The state must be written out before data.json stops
   * carrying it.
   */
  needsStateWrite: boolean;
}

/**
 * The disk cache read back from state.json: every collection must be an array
 * of objects carrying a string id. Anything else is dropped, and a cache with
 * nothing usable left is null.
 *
 * It used to accept any object, and the engine then called `.map()` on each
 * collection: a state.json holding `tasks: {}` passed the read and threw
 * `map is not a function` in the SyncEngine constructor, before the commands
 * and the listeners were registered (B79). The engine calls this too
 * (hydrateCache): a cache can also arrive from a caller that did not go
 * through normalizeState.
 */
export function normalizeCache(raw: unknown): SyncCache | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const list = <T>(value: unknown): T[] =>
    Array.isArray(value)
      ? value.filter(
          (item): item is T =>
            typeof item === "object"
            && item !== null
            && typeof (item as { id?: unknown }).id === "string",
        )
      : [];
  const cache: SyncCache = {
    savedAt: typeof c.savedAt === "number" ? c.savedAt : 0,
    tasks: list(c.tasks),
    projects: list(c.projects),
    labels: list(c.labels),
    sections: list(c.sections),
    fields: list(c.fields),
    timeEntries: list(c.timeEntries),
  };
  const kept = cache.tasks.length + cache.projects.length + cache.labels.length
    + cache.sections.length + (cache.fields?.length ?? 0) + (cache.timeEntries?.length ?? 0);
  return kept > 0 ? cache : null;
}

/** A state read back from a file: shapes checked by hand, defaults filled. */
export function normalizeState(raw: Partial<PluginState> | null | undefined): PluginState {
  const s: Partial<PluginState> = raw ?? {};
  return {
    syncCursor: typeof s.syncCursor === "number" ? s.syncCursor : DEFAULT_STATE.syncCursor,
    syncGeneration: typeof s.syncGeneration === "string" ? s.syncGeneration : null,
    deviceId: typeof s.deviceId === "string" ? s.deviceId : null,
    cache: normalizeCache(s.cache),
    outbox: normalizeOutbox(s.outbox),
  };
}

/**
 * Settings read back from data.json: shapes checked by hand, like the state,
 * defaults filled. A `pollInterval` that is not a usable number (NaN from a
 * hand-edited file, a string, 0) reached `setTimeout` as 0 ms: a sync exchange
 * in a tight loop. Same for a boolean stored as text, which would be truthy.
 */
export function normalizeSettings(
  raw: Partial<PluginSettings> & Record<string, unknown>,
): PluginSettings {
  const s = raw;
  const poll = typeof s.pollInterval === "number" && Number.isFinite(s.pollInterval)
    ? s.pollInterval
    : 0;
  const bool = (value: unknown, fallback: boolean) =>
    typeof value === "boolean" ? value : fallback;
  const text = (value: unknown, fallback: string) =>
    typeof value === "string" ? value : fallback;
  return {
    // Keys this version does not know (a setting added by a later one) ride
    // along untouched: downgrading must not throw them away.
    ...(raw as Record<string, unknown>),
    serverUrl: text(s.serverUrl, DEFAULT_SETTINGS.serverUrl),
    apiToken: text(s.apiToken, DEFAULT_SETTINGS.apiToken),
    // Any positive number goes through; the engine floors it at one second.
    pollInterval: poll > 0 ? poll : DEFAULT_SETTINGS.pollInterval,
    allowEdit: bool(s.allowEdit, DEFAULT_SETTINGS.allowEdit),
    inlineEdit: bool(s.inlineEdit, DEFAULT_SETTINGS.inlineEdit),
    allowCreate: bool(s.allowCreate, DEFAULT_SETTINGS.allowCreate),
    showMeta: bool(s.showMeta, DEFAULT_SETTINGS.showMeta),
    ribbonIcon: bool(s.ribbonIcon, DEFAULT_SETTINGS.ribbonIcon),
    connectedUser: typeof s.connectedUser === "string" ? s.connectedUser : null,
    connectedVersion: typeof s.connectedVersion === "string" ? s.connectedVersion : null,
  };
}

/**
 * Read the two files back: settings from data.json, state from state.json.
 * When state.json does not exist (an install made before the split), the state
 * is taken from the keys data.json still carries, and dropped from the
 * settings object.
 */
export function splitPluginData(
  saved: (Partial<PluginSettings> & Record<string, unknown>) | null,
  stored: Partial<PluginState> | null,
): LoadedPluginData {
  const data: Record<string, unknown> = { ...(saved ?? {}) };
  const legacy: Record<string, unknown> = {};
  for (const key of LEGACY_STATE_KEYS) {
    if (key in data) {
      legacy[key] = data[key];
      delete data[key];
    }
  }
  return {
    settings: normalizeSettings(data),
    state: normalizeState(stored ?? legacy),
    needsStateWrite: stored === null,
  };
}

/**
 * What goes into data.json. The state is folded back in while state.json has
 * not been written yet: nothing is dropped from data.json before the state
 * file holds it (the offline outbox above all).
 */
export function dataJsonPayload(
  settings: PluginSettings,
  state: PluginState,
  statePersisted: boolean,
): Record<string, unknown> {
  return statePersisted ? { ...settings } : { ...settings, ...state };
}

/**
 * Guarded cache snapshot: never replace a non-empty cache with an empty one
 * (e.g. a generation-bump initial load against an emptied project). The
 * network state stays authoritative in memory either way. Returns the cache
 * to keep.
 *
 * `authoritative` lifts the guard: the store this snapshot comes from
 * completed a full load, so an empty snapshot is the truth (an account emptied
 * or reinstalled) and not a half-filled store. Without it the old cache stayed
 * on disk, and the next offline start put back tasks that no longer exist.
 */
export function mergeCacheSnapshot(
  previous: SyncCache | null | undefined,
  snapshot: SyncCache,
  authoritative = false,
): SyncCache | null {
  const hasData = snapshot.tasks.length > 0 || snapshot.projects.length > 0;
  const hadData = (previous?.tasks.length ?? 0) > 0 || (previous?.projects.length ?? 0) > 0;
  if (!hasData && hadData && !authoritative) return previous ?? null;
  return snapshot;
}
