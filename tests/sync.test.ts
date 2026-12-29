import { describe, it, expect, vi } from "vitest";
import { SyncEngine } from "../src/sync";
import { ApiError } from "../src/api";
import type { OpenTodoAPI } from "../src/api";
import type { Membership, PurgeMarker, SyncCache, SyncOp, Task, Workspace } from "../src/types";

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

// ─── Entities arriving incomplete (R4) ───

describe("entities entering the store", () => {
  it("completes a cached task written by an older version", () => {
    // The cache on disk was written before a field became required.
    const cached = { id: "t1", title: "Milk" } as unknown as Task;
    const engine = new SyncEngine(apiWithOps([]), {
      pollInterval: 100000,
      initialCache: { savedAt: 0, tasks: [cached], projects: [], labels: [], sections: [] },
    });
    const t = engine.tasks.get("t1")!;
    expect(t.title).toBe("Milk");
    expect(t.priority).toBe(4);
    expect(t.labels).toEqual([]);
    expect(t.due).toBeNull();
    expect(t.completed_at).toBeNull();
    expect(t.deleted_at).toBeNull();
    expect(t.created_at).toBe(0);
  });

  it("un cache JSON valide mais mal forme ne casse pas le constructeur (B79)", () => {
    // state.json avec `tasks: {}` : la lecture passait, puis hydrateCache()
    // appelait .map() sur chaque collection et levait dans le constructeur,
    // avant l'enregistrement des commandes et des listeners.
    const malformed = { savedAt: 0, tasks: {}, projects: "nope", labels: [] };
    const engine = new SyncEngine(apiWithOps([]), {
      pollInterval: 100000,
      initialCache: malformed as unknown as SyncCache,
    });
    expect(engine.tasks.size).toBe(0);
    expect(engine.projects.size).toBe(0);
    // Une collection valide a cote d'une collection cassee est gardee.
    const mixed = new SyncEngine(apiWithOps([]), {
      pollInterval: 100000,
      initialCache: {
        savedAt: 0,
        tasks: [{ id: "t1", title: "Milk" }, null, { title: "sans id" }],
        projects: {},
      } as unknown as SyncCache,
    });
    expect([...mixed.tasks.keys()]).toEqual(["t1"]);
    expect(mixed.tasks.get("t1")!.title).toBe("Milk");
  });

  it("completes a REST answer that misses required fields", async () => {
    const api = {
      // JSON over the wire: nothing guarantees the fields the types declare.
      getTasks: async () => [{ id: "t1", title: "Milk" }],
      getProjects: async () => [],
      getLabels: async () => [],
      getSections: async () => [],
      sync: async () => ({
        applied: 0,
        duplicates: 0,
        ops: [],
        cursor: 10,
        hasMore: false,
        serverTime: 1,
      }),
    } as unknown as OpenTodoAPI;
    // The plugin runs in a browser: schedulePoll() reaches for window.setTimeout.
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.retry();
      engine.stop();

      const t = engine.tasks.get("t1")!;
      expect(t.title).toBe("Milk");
      expect(t.priority).toBe(4);
      expect(t.labels).toEqual([]);
      expect(t.project_id).toBeNull();
      expect(t.deleted_at).toBeNull();
      expect(t.created_at).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }

  });
});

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

describe("getProjectAncestors - cycle de projets (B89)", () => {
  const projectOp = (entityId: string, value: string | null): SyncOp => ({
    id: `op-${entityId}-parent_id`,
    entity: "project",
    entityId,
    field: "parent_id",
    value,
    ts: 1,
    device: "phone",
  });

  it("rend la chaine sans boucler sur deux projets qui se parent", async () => {
    // Le moteur remontait parent_id sans ensemble vu, alors que
    // descendantIds() s'en protege : le rendu (##Projet) et les champs
    // personnalises (fieldApplies) bloquaient Obsidian.
    const engine = new SyncEngine(
      apiWithOps([projectOp("p1", "p2"), projectOp("p2", "p1")]),
      { pollInterval: 100000 },
    );
    await engine.refresh();
    expect(engine.getProjectAncestors("p1").sort()).toEqual(["p1", "p2"]);
    expect(engine.getProjectAncestors("p2").sort()).toEqual(["p1", "p2"]);
  });

  it("s'arrete aussi sur un projet qui est son propre parent", async () => {
    const engine = new SyncEngine(apiWithOps([projectOp("p3", "p3")]), {
      pollInterval: 100000,
    });
    await engine.refresh();
    expect(engine.getProjectAncestors("p3")).toEqual(["p3"]);
  });

  it("garde la chaine complete quand il n'y a pas de cycle", async () => {
    const engine = new SyncEngine(
      apiWithOps([projectOp("child", "middle"), projectOp("middle", "root"), projectOp("root", null)]),
      { pollInterval: 100000 },
    );
    await engine.refresh();
    expect(engine.getProjectAncestors("child")).toEqual(["child", "middle", "root"]);
  });
});

describe("valeurs de champs personnalises par le journal (B97)", () => {
  const fieldOp = (entityId: string, key: string, value: unknown): SyncOp => ({
    id: `op-${entityId}-fields-${key}`,
    entity: "task",
    entityId,
    field: `fields.${key}`,
    value,
    ts: 1,
    device: "phone",
  });

  it("range la valeur dans task.fields, pas dans une propriete « fields.<id> »", async () => {
    // Le serveur ecrit une operation par cle (`fields.<id>`). Posee comme
    // propriete plate, elle laissait task.fields intact : un filtre sur le
    // champ ne voyait la valeur qu'apres un rechargement REST, donc au
    // redemarrage d'Obsidian (constate sur `paid = true`).
    const engine = new SyncEngine(apiWithOps([fieldOp("t1", "f3", true)]), {
      pollInterval: 100000,
    });
    await engine.refresh();
    const task = engine.tasks.get("t1")!;
    expect(task.fields).toEqual({ f3: true });
    expect(Object.keys(task)).not.toContain("fields.f3");
  });

  it("garde les autres cles et note null quand la valeur est effacee", async () => {
    const engine = new SyncEngine(
      apiWithOps([
        fieldOp("t1", "f3", true),
        fieldOp("t1", "f4", "Acme"),
        fieldOp("t1", "f3", null),
      ]),
      { pollInterval: 100000 },
    );
    await engine.refresh();
    expect(engine.tasks.get("t1")!.fields).toEqual({ f3: null, f4: "Acme" });
  });

  it("remplace toujours la carte quand l'operation porte l'objet entier", async () => {
    const whole: SyncOp = {
      id: "op-whole",
      entity: "task",
      entityId: "t1",
      field: "fields",
      value: { f3: true },
      ts: 1,
      device: "phone",
    };
    const engine = new SyncEngine(apiWithOps([whole]), { pollInterval: 100000 });
    await engine.refresh();
    expect(engine.tasks.get("t1")!.fields).toEqual({ f3: true });
  });
});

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
  /** Purge markers the exchange reports (`purged`). */
  purged: PurgeMarker[];
  /** Memberships the exchange reports (`memberships`). */
  memberships: Membership[];
  /** Workspaces the exchange reports (`workspaces`). */
  workspaces: Workspace[];
  /** What /api/v1/me answers (null: no `.me()` support, like a fake client). */
  me: Record<string, unknown> | null;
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
    purged: [],
    memberships: [],
    workspaces: [],
    me: null,
    syncCalls: [],
    restCalls: 0,
    syncBodies: [],
    ...init,
  };
  const api = {
    async sync(req: { cursor: number }) {
      state.syncCalls.push(req.cursor);
      state.syncBodies.push(req);
      const from = Math.min(req.cursor, state.ops.length);
      return {
        applied: 0,
        duplicates: 0,
        ops: state.ops.slice(from),
        cursor: state.ops.length,
        hasMore: false,
        serverTime: 1,
        generation: state.generation ?? undefined,
        purged: state.purged,
        memberships: state.memberships,
        workspaces: state.workspaces,
      };
    },
    async me() {
      return state.me;
    },
    // A queued write never goes through on this server: a bad moment, so the
    // queue is kept (what a test about the queue content needs).
    async updateTask() {
      throw new ApiError(503, "OpenTodo API 503: unavailable");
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

describe("failure logging", () => {
  /** An API whose sync() fails while `failing` holds, answers an idle exchange otherwise. */
  function flakyApi(error: () => unknown) {
    const state = { failing: true };
    const api = {
      async sync() {
        if (state.failing) throw error();
        return { applied: 0, duplicates: 0, ops: [], cursor: 0, hasMore: false, serverTime: 1 };
      },
      async getTasks() {
        return [];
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

  function captureConsole() {
    const warn: unknown[][] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
      warn.push(a);
    });
    return {
      warn,
      restore: () => warnSpy.mockRestore(),
    };
  }

  it("logs an offline poll once, and again only after the connection came back", async () => {
    const { api, state } = flakyApi(() => new Error("net::ERR_INTERNET_DISCONNECTED"));
    const log = captureConsole();
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.refresh();
      await engine.refresh();
      await engine.refresh();

      // One line for three failed polls (an offline session polls every 30 s).
      expect(log.warn).toHaveLength(1);
      expect(log.warn[0]).toHaveLength(1); // the message alone, no Error stack
      expect(String(log.warn[0][0])).toContain(
        "sync exchange failed: net::ERR_INTERNET_DISCONNECTED",
      );

      // A successful exchange forgets the failure, silently.
      state.failing = false;
      await engine.refresh();
      expect(log.warn).toHaveLength(1);

      // A new failure episode is logged again.
      state.failing = true;
      await engine.refresh();
      await engine.refresh();
      expect(log.warn).toHaveLength(2);
    } finally {
      log.restore();
    }
  });

  it("keeps the Error object for a failure that is not a network one", async () => {
    const boom = new TypeError("boom");
    const { api } = flakyApi(() => boom);
    const log = captureConsole();
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.refresh();
      await engine.refresh();

      expect(log.warn).toHaveLength(1);
      expect(log.warn[0][1]).toBe(boom); // the stack is kept for diagnosis
    } finally {
      log.restore();
    }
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

// ─── A server that says hasMore without moving the cursor (B45) ───

describe("pagination guard", () => {
  it("stops on a page that moved nothing, and later refreshes still run", async () => {
    let calls = 0;
    const api = {
      getTasks: async () => [],
      getProjects: async () => [],
      getLabels: async () => [],
      getSections: async () => [],
      sync: async () => {
        calls++;
        return {
          applied: 0,
          duplicates: 0,
          ops: [],
          cursor: 10,
          hasMore: true,
          serverTime: 1,
        };
      },
    } as unknown as OpenTodoAPI;
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      // Without the guard this never returns (and syncInFlight stays set, so
      // the refresh below would wait on it for good).
      await engine.retry();
      expect(calls).toBeLessThan(10);
      await engine.refresh();
      engine.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ─── Conformité API 1.32 : purge, membres, compte (28/12/2026) ───

describe("purge markers", () => {
  it("removes a purged task and the queued op that touched it", async () => {
    const { api } = server({ purged: [{ entity: "task", entityId: "t1" }] });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCache: {
        savedAt: 0,
        tasks: [task("t1", "gone for good"), task("t2", "kept")],
        projects: [],
        labels: [],
        sections: [],
      },
      initialOutbox: [
        { id: "op-1", kind: "update", payload: { title: "edited offline" }, taskId: "t1", createdAt: 1 },
        { id: "op-2", kind: "update", payload: { title: "edited offline" }, taskId: "t2", createdAt: 2 },
      ],
    });

    await engine.refresh();

    expect(engine.tasks.has("t1")).toBe(false);
    expect(engine.tasks.has("t2")).toBe(true);
    // The queued write for the purged task went with it; the other one stays.
    expect(engine.pendingCount).toBe(1);
  });

  it("removes a purged project with its sections and tasks", async () => {
    const { api } = server({ purged: [{ entity: "project", entityId: "p1" }] });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCache: {
        savedAt: 0,
        tasks: [
          { ...task("t1", "in the project"), project_id: "p1" },
          task("t2", "in the inbox"),
        ],
        projects: [{ id: "p1", name: "Jardin", parent_id: null, deleted_at: 1 }],
        labels: [],
        sections: [{ id: "s1", name: "Old", project_id: "p1", deleted_at: null }],
      },
    });

    await engine.refresh();

    expect(engine.projects.has("p1")).toBe(false);
    expect(engine.sections.has("s1")).toBe(false);
    expect([...engine.tasks.keys()]).toEqual(["t2"]);
  });

  it("removes a purged custom field definition (B59)", async () => {
    const { api } = server({ purged: [{ entity: "field", entityId: "f1" }] });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCache: {
        savedAt: 0,
        tasks: [],
        projects: [],
        labels: [],
        sections: [],
        fields: [
          { id: "f1", name: "cost", type: "number", deleted_at: null },
          { id: "f2", name: "paid", type: "checkbox", deleted_at: null },
        ],
      },
    });

    await engine.refresh();

    expect(engine.fields.has("f1")).toBe(false);
    expect(engine.fields.has("f2")).toBe(true);
  });

  it("ignores the markers of entities this client does not keep", async () => {
    const { api } = server({
      purged: [
        { entity: "note", entityId: "n1" },
        { entity: "comment", entityId: "c1" },
      ],
    });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCache: { savedAt: 0, tasks: [task("t1", "kept")], projects: [], labels: [], sections: [] },
    });
    await engine.refresh();
    expect([...engine.tasks.keys()]).toEqual(["t1"]);
  });
});

describe("memberships and the account", () => {
  it("learns the members' names and emails from the exchange", async () => {
    const { api } = server({
      memberships: [
        {
          projectId: "p1",
          role: "owner",
          ownerId: "u1",
          members: [
            { userId: "u1", name: "Sam Lee", email: "sam@example.com", role: "owner" },
            { userId: "u2", name: "Ada", email: "ada@example.com", role: "editor" },
          ],
        },
      ],
    });
    const engine = new SyncEngine(api, { pollInterval: 100000 });

    await engine.refresh();

    expect(engine.memberIdsByName("sam lee")).toEqual(["u1"]);
    expect(engine.memberIdsByName("SAM@example.com")).toEqual(["u1"]);
    expect(engine.memberIdsByName("ada")).toEqual(["u2"]);
    expect(engine.memberIdsByName("nobody")).toEqual([]);
    expect(engine.memberIdsByName("")).toEqual([]);
  });

  it("reads the account id and keep_open_subtasks from /api/v1/me", async () => {
    const { api } = server({
      me: {
        user: { id: "acct-me", name: "Andrei", email: "andrei@example.com" },
        keep_open_subtasks: true,
      },
    });
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.retry();
      engine.stop();

      expect(engine.myUserId).toBe("acct-me");
      expect(engine.keepOpenSubtasks).toBe(true);
      expect(engine.memberIdsByName("andrei")).toEqual(["acct-me"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the defaults when /api/v1/me answers nothing", async () => {
    const { api } = server({ me: null });
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.retry();
      engine.stop();

      expect(engine.myUserId).toBeNull();
      expect(engine.keepOpenSubtasks).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("completing a task and its subtasks", () => {
  /** A server that records the PATCHes it receives. */
  function pushApi(tasks: Task[], me: Record<string, unknown>) {
    const updates: Array<{ id: string; patch: Partial<Task> }> = [];
    const api = {
      getTasks: async () => tasks.map((t) => ({ ...t })),
      getProjects: async () => [],
      getLabels: async () => [],
      getSections: async () => [],
      sync: async () => ({
        applied: 0,
        duplicates: 0,
        ops: [],
        cursor: 1,
        hasMore: false,
        serverTime: 1,
      }),
      me: async () => me,
      updateTask: async (id: string, patch: Partial<Task>) => {
        updates.push({ id, patch });
        const found = tasks.find((t) => t.id === id)!;
        return { ...found, ...patch };
      },
    } as unknown as OpenTodoAPI;
    return { api, updates };
  }

  function family(): Task[] {
    const parent = task("p", "parent");
    const child = task("c", "child");
    child.parent_id = "p";
    return [parent, child];
  }

  it("completes the open subtasks too by default, as the app does", async () => {
    const { api, updates } = pushApi(family(), {
      user: { id: "acct-me", name: "Me" },
      keep_open_subtasks: false,
    });
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.retry();
      engine.stop();

      await engine.pushCompleteTask("p");

      expect(updates.map((u) => u.id).sort()).toEqual(["c", "p"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves the subtasks open when the account keeps open subtasks", async () => {
    const { api, updates } = pushApi(family(), {
      user: { id: "acct-me", name: "Me" },
      keep_open_subtasks: true,
    });
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.retry();
      engine.stop();

      await engine.pushCompleteTask("p");

      expect(updates.map((u) => u.id)).toEqual(["p"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ─── Conformite API 1.32 : champs perso, temps passe, workspaces ───

describe("custom fields, time entries and workspaces", () => {
  it("applies field and time_entry ops from the log", async () => {
    const { api } = server({
      ops: [
        { id: "f1", entity: "field", entityId: "fd1", field: "name", value: "cost", ts: 1, device: "web" },
        { id: "f2", entity: "field", entityId: "fd1", field: "type", value: "number", ts: 1, device: "web" },
        { id: "f3", entity: "field", entityId: "fd1", field: "project_id", value: "p1", ts: 1, device: "web" },
        { id: "e1", entity: "time_entry", entityId: "te1", field: "task_id", value: "t1", ts: 1, device: "web" },
        { id: "e2", entity: "time_entry", entityId: "te1", field: "started_at", value: 1000, ts: 1, device: "web" },
        { id: "e3", entity: "time_entry", entityId: "te1", field: "ended_at", value: 2000, ts: 1, device: "web" },
      ],
    });
    const engine = new SyncEngine(api, { pollInterval: 100000 });

    await engine.refresh();

    expect(engine.fields.get("fd1")?.name).toBe("cost");
    expect(engine.fields.get("fd1")?.type).toBe("number");
    expect(engine.fields.get("fd1")?.project_id).toBe("p1");
    expect(engine.timeEntries.get("te1")?.task_id).toBe("t1");
    expect(engine.timeEntries.get("te1")?.ended_at).toBe(2000);
    // Both are part of the cache snapshot, so an offline start keeps them.
    const snap = engine.snapshot();
    expect(snap.fields?.map((f) => f.id)).toEqual(["fd1"]);
    expect(snap.timeEntries?.map((e) => e.id)).toEqual(["te1"]);
  });

  it("hydrates fields and time entries from the cache, and accepts a cache without them", () => {
    const { api } = server({});
    const withData = new SyncEngine(api, {
      pollInterval: 100000,
      initialCache: {
        savedAt: 0,
        tasks: [],
        projects: [],
        labels: [],
        sections: [],
        fields: [{ id: "fd1", name: "cost", type: "number", project_id: "p1", deleted_at: null }],
        timeEntries: [{ id: "te1", task_id: "t1", started_at: 1000, ended_at: 2000, deleted_at: null }],
      },
    });
    expect(withData.fields.get("fd1")?.name).toBe("cost");
    expect(withData.timeEntries.get("te1")?.started_at).toBe(1000);

    // A cache written before these entities existed has neither list.
    const older = new SyncEngine(api, {
      pollInterval: 100000,
      initialCache: { savedAt: 0, tasks: [], projects: [], labels: [], sections: [] },
    });
    expect(older.fields.size).toBe(0);
    expect(older.timeEntries.size).toBe(0);
  });

  it("reads custom fields and tracked time from REST at startup", async () => {
    const api = {
      getTasks: async () => [],
      getProjects: async () => [],
      getLabels: async () => [],
      getSections: async () => [],
      getFields: async () => [{ id: "fd1", name: "cost", type: "number", project_id: "p1" }],
      getTimeEntries: async () => ({
        entries: [{ id: "te1", taskId: "t1", startedAt: 1000, endedAt: 2000 }],
      }),
      sync: async () => ({
        applied: 0,
        duplicates: 0,
        ops: [],
        cursor: 1,
        hasMore: false,
        serverTime: 1,
      }),
    } as unknown as OpenTodoAPI;
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      await engine.retry();
      engine.stop();

      expect(engine.fields.get("fd1")?.name).toBe("cost");
      expect(engine.timeEntries.get("te1")?.started_at).toBe(1000);
      expect(engine.timeEntries.get("te1")?.ended_at).toBe(2000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("learns the workspaces from the exchange, and resolves names", async () => {
    const { api } = server({
      workspaces: [
        { id: "w1", name: "Home" },
        { id: "w2", name: "Side projects" },
        { id: "w3", name: "Default", default: true },
      ],
    });
    const engine = new SyncEngine(api, { pollInterval: 100000 });

    await engine.refresh();

    expect(engine.workspaceIdsByName("home")).toEqual(["w1"]);
    expect(engine.workspaceIdsByName("Side  projects ")).toEqual([]);
    expect(engine.workspaceIdsByName("Side projects")).toEqual(["w2"]);
    expect(engine.workspaceIdsByName("nowhere")).toEqual([]);
    expect(engine.defaultWorkspaceId).toBe("w3");
  });

  it("drops the tracked time of a purged task", async () => {
    const { api } = server({ purged: [{ entity: "task", entityId: "t1" }] });
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCache: {
        savedAt: 0,
        tasks: [task("t1", "gone")],
        projects: [],
        labels: [],
        sections: [],
        timeEntries: [
          { id: "e1", task_id: "t1", started_at: 1, ended_at: 2, deleted_at: null },
          { id: "e2", task_id: "t2", started_at: 1, ended_at: 2, deleted_at: null },
        ],
      },
    });

    await engine.refresh();

    expect([...engine.timeEntries.keys()]).toEqual(["e2"]);
  });
});

describe("chargement initial : appels concurrents (B65)", () => {
  it("retry() rejoint le chargement en cours au lieu d'en lancer un second", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const api = {
      getTasks: async () => {
        calls++;
        await gate;
        return [task("t1", "Milk")];
      },
      getProjects: async () => [],
      getLabels: async () => [],
      getSections: async () => [],
      sync: async () => ({
        applied: 0,
        duplicates: 0,
        ops: [],
        cursor: 1,
        hasMore: false,
        serverTime: 1,
      }),
    } as unknown as OpenTodoAPI;
    vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
    try {
      const engine = new SyncEngine(api, { pollInterval: 100000 });
      const first = engine.start();
      const second = engine.retry();
      release();
      await Promise.all([first, second]);
      engine.stop();

      expect(calls).toBe(1);
      expect(engine.tasks.has("t1")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("revue du 28/12 : petits correctifs d'info (B68, B69)", () => {
  it("ne compte pas une op pour une entite que le client ne garde pas (B68)", async () => {
    // Une op `note` ne touche rien : elle ne doit pas declencher d'ecriture de
    // cache ni de rendu (la version du store ne bouge pas).
    const noteOp: SyncOp = {
      id: "n1",
      entity: "note",
      entityId: "x",
      field: "body",
      value: "hello",
      ts: 1,
      device: "phone",
    };
    const engine = new SyncEngine(apiWithOps([noteOp]), { pollInterval: 100000 });
    const before = engine.version;
    await engine.refresh();
    expect(engine.version).toBe(before);

    const other = new SyncEngine(apiWithOps([op("title", "Milk")]), { pollInterval: 100000 });
    const v0 = other.version;
    await other.refresh();
    expect(other.version).toBeGreaterThan(v0);
  });

  it("ne resout pas un projet archive par son nom (B69)", () => {
    const engine = new SyncEngine(apiWithOps([]), { pollInterval: 100000 });
    engine.projects.set("old", {
      id: "old",
      name: "Archive",
      parent_id: null,
      deleted_at: null,
      archived: true,
    });
    engine.projects.set("live", { id: "live", name: "Coolo", parent_id: null, deleted_at: null });
    expect(engine.findProjectByName("Archive")).toBeUndefined();
    expect(engine.findProjectByName("Coolo")?.id).toBe("live");
  });
});

describe("revue du 29/12 : pagination et generation (B76, B77)", () => {
  it("un rechargement impose par une nouvelle generation est retente apres une panne (B76)", async () => {
    const { api } = server({
      generation: "g2",
      ops: [op("title", "du nouveau journal", "t-new")],
      restTasks: [task("t-rest", "sur le serveur")],
    });
    // Le chargement REST echoue au premier passage (panne du serveur).
    let restBroken = true;
    let getTasksCalls = 0;
    const realGetTasks = api.getTasks.bind(api);
    api.getTasks = async () => {
      getTasksCalls++;
      if (restBroken) throw new ApiError(500, "OpenTodo API 500: boom");
      return realGetTasks();
    };
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 5,
      initialGeneration: "g1",
    });

    await engine.refresh();

    // La generation et le curseur sont deja enregistres, le rechargement a
    // echoue : la tache du nouveau journal est la, pas celles de REST.
    expect(getTasksCalls).toBe(1);
    expect(engine.loaded).toBe(false);
    expect([...engine.tasks.keys()]).toEqual(["t-new"]);

    // Le tick suivant ne voit plus de nouvelle generation : sans drapeau, le
    // rechargement n'etait jamais retente et les entites absentes de la
    // sauvegarde restauree restaient en place.
    restBroken = false;
    await engine.refresh();
    expect(getTasksCalls).toBe(2);
    expect([...engine.tasks.keys()]).toEqual(["t-rest"]);
  });

  it("publie quand seule la liste des workspaces ou des membres change (B83)", async () => {
    // Workspaces et memberships arrivent hors ops et nourrissent les filtres
    // workspace: et assigned: : une page qui ne porte qu'un renommage ou un
    // nouveau membre doit publier, sinon le memo de selection garde l'ancien
    // resultat.
    const { api, state } = server({
      generation: "g1",
      ops: [],
      workspaces: [{ id: "w1", name: "Perso", default: true }],
    });
    let cacheWrites = 0;
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      initialCursor: 0,
      initialGeneration: "g1",
      onCacheChange: () => cacheWrites++,
    });

    await engine.refresh();
    expect(engine.workspaceIdsByName("Perso")).toEqual(["w1"]);
    expect(engine.version).toBeGreaterThan(0);
    expect(cacheWrites).toBe(1);

    // Le tick suivant rapporte le meme repertoire : rien de neuf, rien de publie.
    const version = engine.version;
    await engine.refresh();
    expect(engine.version).toBe(version);
    expect(cacheWrites).toBe(1);

    // Un membre appris par les memberships : on publie.
    state.memberships = [
      { projectId: "p1", members: [{ userId: "u1", name: "Alice", email: "a@example.org" }] },
    ];
    await engine.refresh();
    expect(engine.memberIdsByName("Alice")).toEqual(["u1"]);
    expect(engine.version).toBeGreaterThan(version);
  });

  it("une pagination interrompue publie quand meme la page appliquee (B77)", async () => {
    let page = 0;
    const api = {
      async sync() {
        page++;
        if (page === 1) {
          return {
            applied: 0,
            duplicates: 0,
            ops: [op("title", "page 1", "t1")],
            cursor: 1,
            hasMore: true,
            serverTime: 1,
          };
        }
        if (page === 2) throw new ApiError(500, "OpenTodo API 500: boom");
        // Le tick rattrapeur : plus rien de nouveau.
        return { applied: 0, duplicates: 0, ops: [], cursor: 1, hasMore: false, serverTime: 1 };
      },
    } as unknown as OpenTodoAPI;
    let cacheWrites = 0;
    const engine = new SyncEngine(api, {
      pollInterval: 100000,
      onCacheChange: () => cacheWrites++,
    });
    let notified = 0;
    engine.addListener(() => notified++);

    await engine.refresh();

    // La page 1 est appliquee puis publiee avant que la page 2 echoue : le
    // rendu et le cache la voient tout de suite.
    expect(engine.tasks.get("t1")!.title).toBe("page 1");
    expect(notified).toBeGreaterThan(0);
    expect(cacheWrites).toBe(1);
    const versionAfterFirst = engine.version;

    // Le tick suivant ne rapporte rien : il n'a plus rien a publier.
    await engine.refresh();
    expect(engine.version).toBe(versionAfterFirst);
    expect(cacheWrites).toBe(1);
  });
});
