import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PluginPersistence } from "../src/persistence";
import type { PersistenceFiles, PersistenceView } from "../src/persistence";
import { DEFAULT_SETTINGS, DEFAULT_STATE } from "../src/types";
import type { PluginSettings, PluginState, SyncCache } from "../src/types";

const STATE_PATH = ".obsidian/plugins/opentodo-shortcodes/state.json";

/** What a written state.json parses back to. */
function parseState(text: string): PluginState {
  return JSON.parse(text) as PluginState;
}

function cache(tasks: number): SyncCache {
  return {
    savedAt: 1,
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
    projects: [],
    labels: [],
    sections: [],
  };
}

/** The two files in memory, with a log of what was written and set aside. */
function setup(initial: Record<string, string> = {}) {
  const stored = new Map<string, string>(Object.entries(initial));
  const log = {
    data: [] as Record<string, unknown>[],
    state: [] as string[],
    renames: [] as Array<[string, string]>,
  };
  const files: PersistenceFiles = {
    statePath: () => STATE_PATH,
    writeData: async (payload) => {
      log.data.push(payload);
    },
    readText: async (path) => stored.get(path) ?? null,
    writeText: async (path, text) => {
      log.state.push(text);
      stored.set(path, text);
    },
    rename: async (from, to) => {
      log.renames.push([from, to]);
      const text = stored.get(from);
      if (text === undefined) throw new Error("ENOENT");
      stored.delete(from);
      stored.set(to, text);
    },
  };
  const settings: PluginSettings = { ...DEFAULT_SETTINGS };
  const state: PluginState = { ...DEFAULT_STATE, outbox: [] };
  let snapshot: { cache: SyncCache; authoritative: boolean } | null = null;
  const view: PersistenceView = {
    settings: () => settings,
    state: () => state,
    snapshot: () => snapshot,
  };
  const persistence = new PluginPersistence(files, view);
  return {
    persistence,
    files,
    log,
    settings,
    state,
    stored,
    setSnapshot: (s: { cache: SyncCache; authoritative: boolean } | null) => {
      snapshot = s;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  // The plugin runs in a browser: the debounces reach for window.setTimeout.
  vi.stubGlobal("window", {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PluginPersistence reads", () => {
  it("reads state.json back, and answers null when it does not exist", async () => {
    const { persistence, stored } = setup();
    expect(await persistence.readState()).toBeNull();
    stored.set(STATE_PATH, JSON.stringify({ syncCursor: 5 }));
    expect(await persistence.readState()).toEqual({ syncCursor: 5 });
  });

  it("sets an unreadable state.json aside and answers null", async () => {
    const { persistence, log, stored } = setup({ [STATE_PATH]: "{ not json" });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await persistence.readState()).toBeNull();
      const aside = STATE_PATH.replace(/\.json$/, ".corrupt.json");
      expect(log.renames).toEqual([[STATE_PATH, aside]]);
      expect(stored.get(aside)).toBe("{ not json");
      expect(stored.has(STATE_PATH)).toBe(false);
    } finally {
      errors.mockRestore();
    }
  });

  it("writes nothing when the plugin folder is unknown", async () => {
    const { persistence, files, log } = setup();
    files.statePath = () => null;
    await persistence.saveState();
    expect(log.state).toHaveLength(0);
  });
});

describe("PluginPersistence writes", () => {
  it("writes state.json once, and skips a save whose content did not change", async () => {
    const { persistence, log, state } = setup();
    await persistence.saveState();
    expect(log.state).toHaveLength(1);
    await persistence.saveState();
    expect(log.state).toHaveLength(1);

    state.syncCursor = 7;
    await persistence.saveState();
    expect(log.state).toHaveLength(2);
    expect(parseState(log.state[1]).syncCursor).toBe(7);
  });

  it("markStateRead arms the flag: same state skipped, and data.json drops the state", async () => {
    const { persistence, log, state } = setup();
    state.syncCursor = 3;
    persistence.markStateRead(state);

    await persistence.saveState();
    expect(log.state).toHaveLength(0);

    await persistence.saveSettings();
    expect(log.data).toHaveLength(1);
    expect(log.data[0].serverUrl).toBe(DEFAULT_SETTINGS.serverUrl);
    expect("syncCursor" in log.data[0]).toBe(false);
    expect("cache" in log.data[0]).toBe(false);
    expect("outbox" in log.data[0]).toBe(false);
  });

  it("data.json carries the state until state.json has been written", async () => {
    // Upgrade path: a failed state.json write must not drop the outbox.
    const { persistence, log, state } = setup();
    state.outbox = [{ id: "k", kind: "create", payload: { title: "offline" }, createdAt: 1 }];
    await persistence.saveSettings();
    expect(log.data[0].outbox).toEqual(state.outbox);
    expect(log.data[0].syncCursor).toBe(0);
  });

  it("skips an unchanged data.json write, and writes again once a setting moves", async () => {
    const { persistence, log, settings } = setup();
    await persistence.saveSettings();
    await persistence.saveSettings();
    expect(log.data).toHaveLength(1);
    settings.showMeta = false;
    await persistence.saveSettings();
    expect(log.data).toHaveLength(2);
    expect(log.data[1].showMeta).toBe(false);
  });

  it("serialises the writes: one in flight, the last value wins", async () => {
    const { persistence, files, log, state } = setup();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const original = files.writeText.bind(files);
    files.writeText = async (path, text) => {
      await gate;
      return original(path, text);
    };

    state.syncCursor = 1;
    const first = persistence.saveState();
    // Two more changes while the first write is still on disk: they coalesce
    // into one write, and the middle value never reaches the file.
    state.syncCursor = 2;
    const second = persistence.saveState();
    state.syncCursor = 3;
    const third = persistence.saveState();
    release();
    await Promise.all([first, second, third]);

    expect(log.state).toHaveLength(2);
    expect(parseState(log.state[0]).syncCursor).toBe(1);
    expect(parseState(log.state[1]).syncCursor).toBe(3);
  });

  it("logs a refused write and tries again on the next save", async () => {
    const { persistence, files, log } = setup();
    const original = files.writeData.bind(files);
    let refuse = true;
    files.writeData = async (payload) => {
      if (refuse) throw new Error("disk full");
      return original(payload);
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // The rejection does not escape: every caller uses `void saveSettings()`.
      await persistence.saveSettings();
      expect(errors).toHaveBeenCalled();
      expect(log.data).toHaveLength(0);

      // The content was not marked as saved: the same settings are written again.
      refuse = false;
      await persistence.saveSettings();
      expect(log.data).toHaveLength(1);
    } finally {
      errors.mockRestore();
    }
  });
});

describe("PluginPersistence debounces", () => {
  it("coalesces a burst of settings changes into one data.json write after 400 ms", async () => {
    const { persistence, log } = setup();
    persistence.scheduleSettings();
    persistence.scheduleSettings();
    persistence.scheduleSettings();
    expect(log.data).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(399);
    expect(log.data).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(log.data).toHaveLength(1);
  });

  it("coalesces the state writes too, and a direct save drops the pending timer", async () => {
    const { persistence, log, state } = setup();
    persistence.scheduleState();
    state.syncCursor = 4;
    persistence.scheduleState();
    await vi.advanceTimersByTimeAsync(400);
    expect(log.state).toHaveLength(1);
    expect(parseState(log.state[0]).syncCursor).toBe(4);

    // saveState() while a timer waits: written once, now, and not again later.
    state.syncCursor = 5;
    persistence.scheduleState();
    await persistence.saveState();
    await vi.advanceTimersByTimeAsync(1000);
    expect(log.state).toHaveLength(2);
    expect(parseState(log.state[1]).syncCursor).toBe(5);
  });

  it("drops the pending timers without writing when the plugin disconnects", async () => {
    const { persistence, log, setSnapshot } = setup();
    setSnapshot({ cache: cache(2), authoritative: false });
    persistence.scheduleSettings();
    persistence.scheduleState();
    persistence.scheduleCacheSnapshot();
    persistence.cancelPending();
    await vi.advanceTimersByTimeAsync(5000);
    expect(log.data).toHaveLength(0);
    expect(log.state).toHaveLength(0);
  });
});

describe("PluginPersistence cache snapshots", () => {
  it("merges the pending cache snapshot into the state before saving", async () => {
    const { persistence, log, state, setSnapshot } = setup();
    setSnapshot({ cache: cache(2), authoritative: false });
    persistence.scheduleCacheSnapshot();
    expect(log.state).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(log.state).toHaveLength(1);
    expect(parseState(log.state[0]).cache!.tasks).toHaveLength(2);
    expect(state.cache?.tasks).toHaveLength(2);
  });

  it("coalesces a burst of snapshots: the snapshot is read when the timer fires", async () => {
    const { persistence, log, setSnapshot } = setup();
    setSnapshot({ cache: cache(1), authoritative: false });
    persistence.scheduleCacheSnapshot();
    setSnapshot({ cache: cache(3), authoritative: false });
    persistence.scheduleCacheSnapshot();
    await vi.advanceTimersByTimeAsync(2000);
    expect(log.state).toHaveLength(1);
    expect(parseState(log.state[0]).cache!.tasks).toHaveLength(3);
  });

  it("saveState flushes a pending snapshot instead of losing it", async () => {
    // A quit or a disconnect inside the 2 s window: the latest data still
    // reaches the disk.
    const { persistence, log, setSnapshot } = setup();
    setSnapshot({ cache: cache(1), authoritative: false });
    persistence.scheduleCacheSnapshot();
    await persistence.saveState();
    expect(log.state).toHaveLength(1);
    expect(parseState(log.state[0]).cache!.tasks).toHaveLength(1);
    // The timer is gone: nothing more is written.
    await vi.advanceTimersByTimeAsync(3000);
    expect(log.state).toHaveLength(1);
  });

  it("never wipes a non-empty cache with an empty snapshot, unless the store loaded", async () => {
    const { persistence, state, log, setSnapshot } = setup();
    state.cache = cache(3);

    setSnapshot({ cache: cache(0), authoritative: false });
    persistence.scheduleCacheSnapshot();
    await vi.advanceTimersByTimeAsync(2000);
    expect(parseState(log.state[0]).cache!.tasks).toHaveLength(3);

    // A store that completed its load is authoritative: an emptied account is real.
    setSnapshot({ cache: cache(0), authoritative: true });
    persistence.scheduleCacheSnapshot();
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.cache?.tasks).toHaveLength(0);
    expect(parseState(log.state[log.state.length - 1]).cache!.tasks).toHaveLength(0);
  });

  it("writes nothing when there is no snapshot to merge", async () => {
    // Credentials cleared while a snapshot was pending: the state is unchanged
    // and state.json already holds it, so the timer write is skipped.
    const { persistence, log, state } = setup();
    persistence.markStateRead(state);
    persistence.scheduleCacheSnapshot();
    await vi.advanceTimersByTimeAsync(2000);
    expect(log.state).toHaveLength(0);
  });
});
