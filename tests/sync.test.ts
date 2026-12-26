import { describe, it, expect } from "vitest";
import { SyncEngine } from "../src/sync";
import type { OpenTodoAPI } from "../src/api";
import type { SyncOp, Task } from "../src/types";

function op(field: string, value: unknown, entityId = "t1"): SyncOp {
  return { id: `op-${entityId}-${field}`, entity: "task", entityId, field, value, ts: 1, device: "phone" };
}

function task(id: string, title: string): Task {
  return {
    id,
    title,
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: 1,
  };
}

// ─── Ops on an entity this device never saw (B4) ───

function apiWithOps(ops: SyncOp[]): OpenTodoAPI {
  return {
    sync: async () => ({
      applied: ops.length,
      duplicates: 0,
      ops,
      cursor: 10,
      hasMore: false,
      serverTime: 1,
    }),
  } as unknown as OpenTodoAPI;
}

describe("sync ops on an unknown entity", () => {
  it("creates a task with the defaults filled in", async () => {
    const engine = new SyncEngine(apiWithOps([op("title", "Milk")]), { pollInterval: 100000 });
    await engine.refresh();
    const t = engine.tasks.get("t1");
    expect(t).toBeDefined();
    expect(t!.title).toBe("Milk");
    expect(t!.project_id).toBeNull();
    expect(t!.priority).toBe(4);
    expect(t!.due).toBeNull();
    expect(t!.labels).toEqual([]);
    expect(t!.completed_at).toBeNull();
    expect(t!.deleted_at).toBeNull();
    expect(t!.created_at).toBe(0);
  });

  it("keeps a field the ops never sent usable (no undefined left)", async () => {
    const engine = new SyncEngine(apiWithOps([op("position", 3)]), { pollInterval: 100000 });
    await engine.refresh();
    const t = engine.tasks.get("t1");
    expect(t!.title).toBe("");
    expect(t!.due).toBeNull();
    expect(t!.labels).toEqual([]);
  });

  it("lets the later ops overwrite the defaults", async () => {
    const engine = new SyncEngine(
      apiWithOps([op("position", 3), op("title", "Milk"), op("priority", 1)]),
      { pollInterval: 100000 },
    );
    await engine.refresh();
    const t = engine.tasks.get("t1");
    expect(t!.title).toBe("Milk");
    expect(t!.priority).toBe(1);
    expect(t!.position).toBe(3);
  });

  it("does the same for projects, labels and sections", async () => {
    const ops: SyncOp[] = [
      { id: "p", entity: "project", entityId: "p1", field: "name", value: "Work", ts: 1, device: "phone" },
      { id: "l", entity: "label", entityId: "l1", field: "name", value: "urgent", ts: 1, device: "phone" },
      { id: "s", entity: "section", entityId: "s1", field: "name", value: "Now", ts: 1, device: "phone" },
    ];
    const engine = new SyncEngine(apiWithOps(ops), { pollInterval: 100000 });
    await engine.refresh();
    expect(engine.projects.get("p1")!.name).toBe("Work");
    expect(engine.projects.get("p1")!.parent_id).toBeNull();
    expect(engine.projects.get("p1")!.deleted_at).toBeNull();
    expect(engine.labels.get("l1")!.name).toBe("urgent");
    expect(engine.sections.get("s1")!).toEqual({
      id: "s1",
      name: "Now",
      project_id: "",
      deleted_at: null,
    });
  });
});

// ─── Log generation and cursor (B5) ───

/**
 * A server with one operation log. `ops` is the whole log: an exchange at
 * `cursor` returns what comes after, clamped to the log length (a cursor from
 * another log, longer than this one, just reads nothing), and reports the
 * log length as the new cursor, like the real endpoint.
 */
interface ServerState {
  generation: string | null;
  ops: SyncOp[];
  restTasks: Task[];
  /** Cursors the engine asked for, in order. */
  syncCalls: number[];
  /** The whole request bodies, in order. */
  syncBodies: Array<Record<string, unknown>>;
  restCalls: number;
}

function server(init: Partial<ServerState> & { ops?: SyncOp[] }): { api: OpenTodoAPI; state: ServerState } {
  const state: ServerState = {
    generation: null,
    ops: [],
    restTasks: [],
    syncCalls: [],
    restCalls: 0,
    syncBodies: [],
    ...init,
  };
  const api = {
    async sync(req: { cursor: number }) {
      state.syncCalls.push(req.cursor);
      state.syncBodies.push(req as unknown as Record<string, unknown>);
      const from = Math.min(req.cursor, state.ops.length);
      return {
        applied: 0,
        duplicates: 0,
        ops: state.ops.slice(from),
        cursor: state.ops.length,
        hasMore: false,
        serverTime: 1,
        generation: state.generation ?? undefined,
      };
    },
    async getTasks() {
      state.restCalls++;
      return state.restTasks.map((t) => ({ ...t }));
    },
    async getProjects() {
      return [];
    },
    async getLabels() {
      return [];
    },
    async getSections() {
      return [];
    },
  } as unknown as OpenTodoAPI;
  return { api, state };
}

describe("log generation and cursor", () => {
  it("a new generation resets the cursor, reads the new log and reloads from REST", async () => {
    // Server restored from a backup: new generation, shorter log. The saved
    // cursor (5) is past the end of the new log.
    const { api, state } = server({
      generation: "g2",
      ops: [op("title", "from the new log", "t-new")],
      restTasks: [task("t-rest", "on the server")],
    });
    const states: Array<{ cursor: number; generation: string | null }> = [];
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 5,
      initialGeneration: "g1",
      onSyncStateChange: (s) => states.push(s),
    });

    await engine.refresh();

    // The cursor was reset to 0 (read the new log), then the REST reload ran.
    expect(state.syncCalls[0]).toBe(5);
    expect(state.syncCalls).toContain(0);
    expect(state.restCalls).toBe(1);
    // REST wins: what the restored backup no longer holds is gone.
    expect([...engine.tasks.keys()]).toEqual(["t-rest"]);
    expect(states.at(-1)).toEqual({ cursor: 1, generation: "g2" });
  });

  it("does not trust a cursor saved before the server reported a generation", async () => {
    const { api, state } = server({
      generation: "g1",
      ops: [op("title", "one", "t1"), op("title", "two", "t2")],
      restTasks: [task("t-rest", "on the server")],
    });
    const states: Array<{ cursor: number; generation: string | null }> = [];
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 42, // saved when the server sent no generation
      initialGeneration: null,
      onSyncStateChange: (s) => states.push(s),
    });

    await engine.refresh();

    expect(state.syncCalls[0]).toBe(42);
    expect(state.syncCalls).toContain(0);
    expect(state.restCalls).toBe(1);
    expect(states.at(-1)).toEqual({ cursor: 2, generation: "g1" });
  });

  it("same generation: incremental exchange, no REST reload", async () => {
    const { api, state } = server({
      generation: "g1",
      ops: [op("title", "one", "t1"), op("title", "two", "t2"), op("title", "three", "t3")],
      restTasks: [task("t-rest", "on the server")],
    });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 2,
      initialGeneration: "g1",
    });

    await engine.refresh();

    expect(state.syncCalls).toEqual([2]);
    expect(state.restCalls).toBe(0);
    expect(engine.tasks.get("t3")!.title).toBe("three");
    expect(engine.tasks.has("t1")).toBe(false);
  });

  it("a server that sends no generation never resets the cursor", async () => {
    const { api, state } = server({
      generation: null,
      ops: [
        op("title", "one", "t1"),
        op("title", "two", "t2"),
        op("title", "three", "t3"),
        op("title", "four", "t4"),
      ],
    });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 3,
      initialGeneration: null,
    });

    await engine.refresh();

    expect(state.syncCalls).toEqual([3]);
    expect(state.restCalls).toBe(0);
    expect(engine.tasks.get("t4")!.title).toBe("four");
  });

  it("persists the generation even when the exchange brought no op", async () => {
    const { api, state } = server({ generation: "g9", ops: [] });
    const states: Array<{ cursor: number; generation: string | null }> = [];
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 0,
      initialGeneration: null,
      onSyncStateChange: (s) => states.push(s),
    });

    await engine.refresh();

    expect(state.syncCalls).toEqual([0]);
    expect(states.at(-1)).toEqual({ cursor: 0, generation: "g9" });
  });

  it("reports the state once for a new device id, even on an empty log", async () => {
    const { api, state } = server({ generation: null, ops: [] });
    const states: Array<{ cursor: number; generation: string | null }> = [];
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 0,
      initialGeneration: null,
      // No deviceId: the engine generates one, and it has to reach data.json
      // even though the cursor never moves on an empty log.
      onSyncStateChange: (s) => states.push(s),
    });

    await engine.refresh();
    expect(states).toEqual([{ cursor: 0, generation: null }]);

    // The next idle exchange has nothing new to write.
    await engine.refresh();
    expect(states).toEqual([{ cursor: 0, generation: null }]);
    expect(state.syncCalls).toEqual([0, 0]);
  });

  it("does not report an idle exchange once cursor and generation are known", async () => {
    const { api } = server({ generation: "g1", ops: [] });
    const states: Array<{ cursor: number; generation: string | null }> = [];
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 0,
      initialGeneration: "g1",
      deviceId: "obsidian-shortcodes:test",
      onSyncStateChange: (s) => states.push(s),
    });

    await engine.refresh();
    expect(states).toEqual([]);
  });
});

describe("sync request body", () => {
  it("carries no features: only push_only is documented, and this client pulls", async () => {
    const { api, state } = server({ generation: "g1", ops: [] });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 0,
      initialGeneration: "g1",
    });

    await engine.refresh();

    expect(state.syncBodies.length).toBeGreaterThan(0);
    for (const body of state.syncBodies) {
      // B13: "clock_skew" was an encryption error code, not a sync feature.
      expect(body).not.toHaveProperty("features");
      expect(Object.keys(body).sort()).toEqual(["cursor", "device", "ops"]);
    }
  });
});
