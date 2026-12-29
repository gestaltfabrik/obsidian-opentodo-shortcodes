import { describe, it, expect } from "vitest";
import {
  splitPluginData,
  normalizeState,
  dataJsonPayload,
  mergeCacheSnapshot,
  LEGACY_STATE_KEYS,
} from "../src/pluginstate";
import { DEFAULT_SETTINGS, DEFAULT_STATE } from "../src/types";
import type { SyncCache, OutboxOp } from "../src/types";

const snapshot = (tasks: number, projects: number): SyncCache => ({
  savedAt: 1_700_000_000_000,
  tasks: Array.from({ length: tasks }, (_, i) => ({
    id: `t${i}`,
    title: `task ${i}`,
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: 1,
  })),
  projects: Array.from({ length: projects }, (_, i) => ({
    id: `p${i}`,
    name: `project ${i}`,
    parent_id: null,
    deleted_at: null,
  })),
  labels: [],
  sections: [],
});

const op: OutboxOp = { id: "k1", kind: "create", payload: { title: "offline" }, createdAt: 1 };

describe("normalizeState", () => {
  it("fills the defaults for a missing or empty state", () => {
    expect(normalizeState(null)).toEqual(DEFAULT_STATE);
    expect(normalizeState({})).toEqual({
      syncCursor: 0,
      syncGeneration: null,
      deviceId: null,
      cache: null,
      outbox: [],
    });
    // Not the same array instance as the default: a caller may push into it.
    expect(normalizeState(null).outbox).not.toBe(DEFAULT_STATE.outbox);
  });

  it("keeps the values it read", () => {
    const state = normalizeState({
      syncCursor: 42,
      syncGeneration: "gen-1",
      deviceId: "dev-1",
      cache: snapshot(2, 1),
      outbox: [op],
    });
    expect(state.syncCursor).toBe(42);
    expect(state.syncGeneration).toBe("gen-1");
    expect(state.deviceId).toBe("dev-1");
    expect(state.cache?.tasks).toHaveLength(2);
    expect(state.outbox).toEqual([op]);
  });

  it("drops the shapes it cannot trust instead of throwing", () => {
    const state = normalizeState({
      syncCursor: "nope" as unknown as number,
      syncGeneration: 12 as unknown as string,
      deviceId: [] as unknown as string,
      cache: "corrupt" as unknown as SyncCache,
      outbox: "not an array" as unknown as OutboxOp[],
    });
    expect(state).toEqual(DEFAULT_STATE);
  });

  it("drops a cache that is not shaped as one (B79)", () => {
    // Un state.json avec `tasks: {}` passait la lecture, puis hydrateCache()
    // levait « map is not a function » dans le constructeur du moteur.
    expect(normalizeState({ cache: { tasks: {} } as unknown as SyncCache }).cache).toBeNull();
    expect(normalizeState({ cache: [] as unknown as SyncCache }).cache).toBeNull();
    expect(normalizeState({ cache: 42 as unknown as SyncCache }).cache).toBeNull();

    // Une collection cassee est videe, les entrees sans id sont jetees, le
    // reste est garde.
    const kept = normalizeState({
      cache: {
        savedAt: 5,
        tasks: [{ id: "t1", title: "ok" }, null, "nope", { title: "sans id" }],
        projects: "pas une liste",
        labels: [{ id: "l1", name: "urgent" }],
        sections: [],
      } as unknown as SyncCache,
    }).cache;
    expect(kept?.savedAt).toBe(5);
    expect(kept?.tasks.map((t) => t.id)).toEqual(["t1"]);
    expect(kept?.projects).toEqual([]);
    expect(kept?.labels.map((l) => l.id)).toEqual(["l1"]);
  });

  it("normalizes the outbox entries (an old entry without kind is a creation)", () => {
    const state = normalizeState({
      outbox: [
        { id: "a", payload: { title: "old" }, createdAt: 5 } as unknown as OutboxOp,
        { id: "b", kind: "update", payload: {}, createdAt: 6 } as OutboxOp, // no taskId
        { id: "c", kind: "delete", payload: {}, taskId: "t1", createdAt: 7 },
      ],
    });
    expect(state.outbox.map((o) => o.id)).toEqual(["a", "c"]);
    expect(state.outbox[0].kind).toBe("create");
  });
});

describe("splitPluginData", () => {
  it("reads a fresh install: defaults, state from nothing, state file to write", () => {
    const loaded = splitPluginData(null, null);
    expect(loaded.settings).toEqual(DEFAULT_SETTINGS);
    expect(loaded.state).toEqual(DEFAULT_STATE);
    expect(loaded.needsStateWrite).toBe(true);
  });

  it("keeps the settings and takes the state from state.json", () => {
    const loaded = splitPluginData(
      { serverUrl: "to2.example", pollInterval: 60 },
      { syncCursor: 9, cache: snapshot(1, 1), outbox: [op] },
    );
    expect(loaded.settings.serverUrl).toBe("to2.example");
    expect(loaded.settings.pollInterval).toBe(60);
    expect(loaded.settings.allowEdit).toBe(true); // default filled
    expect(loaded.state.syncCursor).toBe(9);
    expect(loaded.state.outbox).toEqual([op]);
    expect(loaded.needsStateWrite).toBe(false);
  });

  it("upgrades a data.json that still carries the state", () => {
    // What a data.json written before the split looks like: settings and
    // state in the same object, and no state.json yet.
    const loaded = splitPluginData(
      {
        serverUrl: "to2.example",
        apiToken: "secret-name",
        syncCursor: 77,
        syncGeneration: "gen-9",
        deviceId: "dev-9",
        cache: snapshot(3, 1),
        outbox: [op],
      },
      null,
    );
    expect(loaded.state.syncCursor).toBe(77);
    expect(loaded.state.syncGeneration).toBe("gen-9");
    expect(loaded.state.deviceId).toBe("dev-9");
    expect(loaded.state.cache?.tasks).toHaveLength(3);
    expect(loaded.state.outbox).toEqual([op]);
    expect(loaded.needsStateWrite).toBe(true);
    // The state keys are gone from the settings object: the next data.json
    // write leaves them out.
    for (const key of LEGACY_STATE_KEYS) {
      expect(key in (loaded.settings as unknown as Record<string, unknown>)).toBe(false);
    }
    expect(loaded.settings.serverUrl).toBe("to2.example");
    expect(loaded.settings.apiToken).toBe("secret-name");
  });

  it("prefers state.json over the legacy keys when both exist", () => {
    const loaded = splitPluginData(
      { serverUrl: "to2.example", syncCursor: 77, outbox: [op] },
      { syncCursor: 5, outbox: [] },
    );
    expect(loaded.state.syncCursor).toBe(5);
    expect(loaded.state.outbox).toEqual([]);
    expect(loaded.needsStateWrite).toBe(false);
  });

  it("keeps the settings it does not know about (forward compatibility)", () => {
    const loaded = splitPluginData({ futureSetting: "kept" }, { syncCursor: 1 });
    expect((loaded.settings as unknown as Record<string, unknown>).futureSetting).toBe("kept");
  });
});

describe("dataJsonPayload", () => {
  it("writes the settings alone once state.json exists", () => {
    const payload = dataJsonPayload(DEFAULT_SETTINGS, { ...DEFAULT_STATE, syncCursor: 3 }, true);
    expect(payload).toEqual({ ...DEFAULT_SETTINGS });
    expect("cache" in payload).toBe(false);
    expect("outbox" in payload).toBe(false);
  });

  it("folds the state back in while state.json has not been written", () => {
    // Upgrade path: a failed state.json write must not drop the outbox from
    // data.json.
    const state = { ...DEFAULT_STATE, syncCursor: 3, outbox: [op] };
    const payload = dataJsonPayload(DEFAULT_SETTINGS, state, false);
    expect(payload.syncCursor).toBe(3);
    expect(payload.outbox).toEqual([op]);
    expect(payload.serverUrl).toBe("");
  });
});

describe("normalizeSettings (data.json read back)", () => {
  it("falls back on a poll interval that is not a usable number", () => {
    // A NaN reached setTimeout as 0 ms: a sync exchange in a tight loop.
    for (const bad of [Number.NaN, 0, -5, "30", null, undefined, Infinity]) {
      const loaded = splitPluginData(
        { pollInterval: bad as unknown as number },
        { syncCursor: 1 },
      );
      expect(loaded.settings.pollInterval).toBe(DEFAULT_SETTINGS.pollInterval);
    }
    expect(splitPluginData({ pollInterval: 60 }, { syncCursor: 1 }).settings.pollInterval).toBe(60);
    expect(splitPluginData({ pollInterval: 2 }, { syncCursor: 1 }).settings.pollInterval).toBe(2);
  });

  it("falls back on a boolean stored as text, and on a number as text", () => {
    const loaded = splitPluginData(
      {
        showMeta: "false" as unknown as boolean,
        allowEdit: 0 as unknown as boolean,
        ribbonIcon: "yes" as unknown as boolean,
        serverUrl: 42 as unknown as string,
        connectedUser: 7 as unknown as string,
      },
      { syncCursor: 1 },
    );
    expect(loaded.settings.showMeta).toBe(DEFAULT_SETTINGS.showMeta);
    expect(loaded.settings.allowEdit).toBe(DEFAULT_SETTINGS.allowEdit);
    expect(loaded.settings.ribbonIcon).toBe(DEFAULT_SETTINGS.ribbonIcon);
    expect(loaded.settings.serverUrl).toBe(DEFAULT_SETTINGS.serverUrl);
    expect(loaded.settings.connectedUser).toBeNull();
  });

  it("keeps the values that are fine, including a false", () => {
    const loaded = splitPluginData(
      { showMeta: false, pollInterval: 15, serverUrl: "https://to2.example" },
      { syncCursor: 1 },
    );
    expect(loaded.settings.showMeta).toBe(false);
    expect(loaded.settings.pollInterval).toBe(15);
    expect(loaded.settings.serverUrl).toBe("https://to2.example");
  });
});

describe("mergeCacheSnapshot", () => {
  it("keeps the new snapshot when it carries data", () => {
    const merged = mergeCacheSnapshot(snapshot(1, 1), snapshot(4, 2));
    expect(merged?.tasks).toHaveLength(4);
  });

  it("replaces an empty previous cache with an empty snapshot", () => {
    const fresh = snapshot(0, 0);
    expect(mergeCacheSnapshot(null, fresh)).toBe(fresh);
    expect(mergeCacheSnapshot(snapshot(0, 0), fresh)).toBe(fresh);
  });

  it("never wipes a non-empty cache with an empty snapshot", () => {
    const previous = snapshot(5, 1);
    expect(mergeCacheSnapshot(previous, snapshot(0, 0))).toBe(previous);
    // Tasks only, projects only: either side counts as data.
    const tasksOnly = snapshot(3, 0);
    expect(mergeCacheSnapshot(tasksOnly, snapshot(0, 0))).toBe(tasksOnly);
  });

  it("accepts an empty snapshot from a store that completed its load", () => {
    // An emptied account (reinstalled, purged): the old cache used to stay on
    // disk and put back tasks that no longer exist at the next offline start.
    const previous = snapshot(5, 1);
    const empty = snapshot(0, 0);
    expect(mergeCacheSnapshot(previous, empty, true)).toBe(empty);
  });

  it("replaces the previous cache with a snapshot that has projects but no task", () => {
    // An account whose tasks are all gone but whose projects remain is real
    // data: the new snapshot wins.
    const merged = mergeCacheSnapshot(snapshot(5, 1), snapshot(0, 1));
    expect(merged?.tasks).toHaveLength(0);
    expect(merged?.projects).toHaveLength(1);
  });
});
