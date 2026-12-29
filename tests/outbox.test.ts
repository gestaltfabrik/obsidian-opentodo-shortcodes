import { describe, it, expect } from "vitest";
import { SyncEngine } from "../src/sync";
import { isNetworkError } from "../src/neterror";
import {
  normalizeOutbox,
  pendingTaskFromOp,
  pendingTaskId,
  isPendingTaskId,
  OutboxQueue,
  PENDING_ID_PREFIX,
} from "../src/outbox";
import type { OutboxOp, SyncOp, Task } from "../src/types";
import { ApiError } from "../src/api";
import type { OpenTodoAPI } from "../src/api";

describe("outbox helpers", () => {
  const item: OutboxOp = {
    id: "key-1",
    kind: "create",
    payload: {
      title: "Milk",
      project_id: "p1",
      due: { date: "2026-12-22" },
      labels: ["l1"],
      priority: 2,
    },
    createdAt: 1000,
  };

  it("builds a pending placeholder task with the payload fields", () => {
    const task = pendingTaskFromOp(item);
    expect(task.id).toBe(PENDING_ID_PREFIX + "key-1");
    expect(task.id).toBe(pendingTaskId(item));
    expect(isPendingTaskId(task.id)).toBe(true);
    expect(task.pending).toBe(true);
    expect(task.title).toBe("Milk");
    expect(task.project_id).toBe("p1");
    expect(task.due).toEqual({ date: "2026-12-22" });
    expect(task.labels).toEqual(["l1"]);
    expect(task.priority).toBe(2);
    expect(task.completed_at).toBeNull();
    expect(task.created_at).toBe(1000);
  });

  it("falls back to the defaults for an empty payload", () => {
    const op: OutboxOp = { id: "k", kind: "create", payload: { title: "Solo" }, createdAt: 5 };
    const task = pendingTaskFromOp(op);
    expect(task.project_id).toBeNull();
    expect(task.priority).toBe(4);
    expect(task.due).toBeNull();
    expect(task.labels).toEqual([]);
    expect(task.parent_id).toBeNull();
  });

  it("carries every field the payload names, not a fixed list", () => {
    // origin, deadline, start and estimate_minutes were dropped by the list the
    // placeholder was built from: a row created offline no longer read like
    // the one the server would hold.
    const item: OutboxOp = {
      id: "k2",
      kind: "create",
      payload: {
        title: "Call the client",
        deadline: "2026-12-20",
        start: "someday",
        estimate_minutes: 30,
        origin: { kind: "obsidian", id: "Notes/a.md", url: "obsidian://open?vault=V&file=a.md" },
        due: { date: "2026-12-22", time: "09:00" },
      },
      createdAt: 7,
    };
    const task = pendingTaskFromOp(item);
    expect(task.title).toBe("Call the client");
    expect(task.deadline).toBe("2026-12-20");
    expect(task.start).toBe("someday");
    expect(task.estimate_minutes).toBe(30);
    expect(task.origin).toEqual({
      kind: "obsidian",
      id: "Notes/a.md",
      url: "obsidian://open?vault=V&file=a.md",
    });
    expect(task.due).toEqual({ date: "2026-12-22", time: "09:00" });
  });

  it("never lets the payload claim the identity or the local flags", () => {
    // The outbox comes back from a JSON file: a payload naming its own id, the
    // pending flag or a timestamp must not break the placeholder row.
    const item = {
      id: "k3",
      kind: "create",
      payload: {
        title: "T",
        id: "srv-9",
        pending: false,
        queued: false,
        created_at: 999,
        completed_at: 5,
        deleted_at: 6,
      },
      createdAt: 7,
    } as unknown as OutboxOp;
    const task = pendingTaskFromOp(item);
    expect(task.id).toBe("pending:k3");
    expect(task.pending).toBe(true);
    expect(task.created_at).toBe(7);
    expect(task.completed_at).toBeNull();
    expect(task.deleted_at).toBeNull();
  });

  it("recognises pending ids, and nothing else", () => {
    expect(isPendingTaskId("pending:abc")).toBe(true);
    expect(isPendingTaskId("9f1c-server-id")).toBe(false);
  });

  it("normalizeOutbox keeps valid entries and drops garbage", () => {
    const kept = normalizeOutbox([
      { id: "ok", payload: { title: "Keep me" }, createdAt: 42 },
      { id: "no-title", payload: {}, createdAt: 43 },
      { id: "", payload: { title: "Empty id" }, createdAt: 44 },
      { payload: { title: "No id" }, createdAt: 45 },
      { id: "no-payload" },
      null,
      "nope",
      17,
    ]);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ id: "ok", payload: { title: "Keep me" }, createdAt: 42 });
  });

  it("normalizeOutbox tolerates a missing or corrupted outbox", () => {
    expect(normalizeOutbox(undefined)).toEqual([]);
    expect(normalizeOutbox(null)).toEqual([]);
    expect(normalizeOutbox("[]")).toEqual([]);
    expect(normalizeOutbox({ id: "x" })).toEqual([]);
  });

  it("normalizeOutbox gives a timestamp to an entry without one", () => {
    const [entry] = normalizeOutbox([{ id: "k", payload: { title: "T" } }]);
    expect(typeof entry.createdAt).toBe("number");
    expect(entry.createdAt).toBeGreaterThan(0);
  });

  it("normalizeOutbox reads entries queued before the queue held edits as creations", () => {
    // data.json written by 0.7.x: no `kind` field at all.
    const ops = normalizeOutbox([{ id: "k", payload: { title: "Old entry" }, createdAt: 1 }]);
    expect(ops).toHaveLength(1);
    expect(ops[0].kind).toBe("create");
  });

  it("normalizeOutbox keeps updates and deletes, with the task they touch", () => {
    const ops = normalizeOutbox([
      { id: "u1", kind: "update", taskId: "srv-1", payload: { completed_at: 12 }, createdAt: 2 },
      { id: "d1", kind: "delete", taskId: "srv-2", payload: {}, createdAt: 3 },
      // An update without its target cannot be replayed.
      { id: "u2", kind: "update", payload: { title: "Orphan" }, createdAt: 4 },
      // An unknown kind is not something we know how to replay.
      { id: "x1", kind: "archive", taskId: "srv-3", payload: {}, createdAt: 5 },
      // A creation still needs its title (the POST body).
      { id: "c1", kind: "create", payload: {}, createdAt: 6 },
    ]);
    expect(ops.map((op) => op.id)).toEqual(["u1", "d1"]);
    expect(ops[0]).toMatchObject({ kind: "update", taskId: "srv-1", payload: { completed_at: 12 } });
    expect(ops[1]).toMatchObject({ kind: "delete", taskId: "srv-2" });
  });
});

describe("OutboxQueue", () => {
  it("notifies with a copy after every mutation, and only when something changed", () => {
    const seen: OutboxOp[][] = [];
    const queue = new OutboxQueue();
    queue.onChange((ops) => seen.push(ops));

    const op = queue.enqueueCreate({ title: "Milk" }, "k1");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(1);
    // A copy: the listener keeps the content it was given when the queue moves on.
    expect(seen[0]).not.toBe(queue.content);

    // Calls that change nothing do not notify.
    expect(queue.remove({ id: "x", kind: "create", payload: { title: "x" }, createdAt: 1 })).toBe(false);
    expect(queue.dropUpdates("srv-1")).toBe(false);
    expect(queue.cancelCreate("pending:nope")).toBeNull();
    expect(seen).toHaveLength(1);

    expect(queue.remove(op)).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual([]);
    expect(queue.length).toBe(0);
  });

  it("reads back only the entries a replay can use", () => {
    const queue = new OutboxQueue([
      { id: "ok", kind: "create", payload: { title: "Keep" }, createdAt: 1 },
      { id: "no-title", kind: "create", payload: {}, createdAt: 2 },
      { id: "no-task", kind: "delete", payload: {}, createdAt: 3 },
    ]);
    expect(queue.content.map((op) => op.id)).toEqual(["ok"]);
  });

  it("folds every update of one task into a single op (last value wins)", () => {
    const queue = new OutboxQueue();
    queue.enqueueUpdate("t1", { priority: 1 });
    queue.enqueueUpdate("t1", { completed_at: 5 });
    queue.enqueueUpdate("t1", { priority: 2 });
    expect(queue.length).toBe(1);
    expect(queue.hasUpdate("t1")).toBe(true);
    expect(queue.hasUpdate("t2")).toBe(false);
    expect(queue.peek()!.payload).toEqual({ priority: 2, completed_at: 5 });
  });

  it("drops the queued updates of a task when its deletion is queued", () => {
    const queue = new OutboxQueue();
    queue.enqueueUpdate("t1", { priority: 1 });
    queue.enqueueUpdate("t2", { priority: 1 });
    queue.enqueueDelete("t1");
    expect(queue.content.map((op) => `${op.kind}:${op.taskId}`)).toEqual([
      "update:t2",
      "delete:t1",
    ]);
  });

  it("garde le titre de la tache dans le payload de la suppression (B101)", () => {
    // La ligne quitte les cartes des la mise en file : le titre doit voyager
    // avec l'op, sinon une suppression refusee plus tard est annoncee sans
    // nom. Le DELETE lui-meme n'envoie aucun corps.
    const queue = new OutboxQueue();
    const op = queue.enqueueDelete("t1", "Pain de mie");
    expect(op.payload).toEqual({ title: "Pain de mie" });
    // Sans titre connu (la tache n'est plus dans le store), le payload reste vide.
    expect(queue.enqueueDelete("t2").payload).toEqual({});
  });

  it("cancelling a creation takes its queued subtree and the ops pointing at it", () => {
    const queue = new OutboxQueue();
    queue.enqueueCreate({ title: "Parent" }, "p");
    queue.enqueueCreate({ title: "Child", parent_id: "pending:p" }, "c");
    queue.enqueueUpdate("pending:c", { priority: 1 });
    queue.enqueueCreate({ title: "Other" }, "o");
    queue.enqueueUpdate("pending:o", { priority: 1 });

    const doomed = queue.cancelCreate("pending:p");

    expect(doomed?.sort()).toEqual(["pending:c", "pending:p"]);
    // The unrelated creation and its queued edit stay.
    expect(
      queue.content.map((op) => `${op.kind}:${op.kind === "create" ? op.id : op.taskId}`),
    ).toEqual(["create:o", "update:pending:o"]);
    // Invariant: nothing left references a pending id that is gone.
    for (const op of queue.content) {
      const target = op.kind === "create" ? op.payload.parent_id : op.taskId;
      expect(["pending:p", "pending:c"]).not.toContain(target);
    }
  });

  it("resolveTempId renames every reference to the server id, and notifies once", () => {
    let calls = 0;
    const queue = new OutboxQueue();
    queue.onChange(() => calls++);
    queue.enqueueCreate({ title: "Parent" }, "p");
    queue.enqueueCreate({ title: "Child", parent_id: "pending:p" }, "c");
    queue.enqueueUpdate("pending:p", { priority: 1 });

    calls = 0;
    queue.resolveTempId("pending:p", "srv-1");
    expect(calls).toBe(1);
    expect(queue.content[0].payload.parent_id).toBeUndefined();
    expect(queue.content[1].payload.parent_id).toBe("srv-1");
    expect(queue.content[2].taskId).toBe("srv-1");

    // Nothing points at the old pending id any more: a second call is silent.
    queue.resolveTempId("pending:p", "srv-2");
    expect(calls).toBe(1);
    expect(queue.content[2].taskId).toBe("srv-1");
  });
});

describe("isNetworkError", () => {
  it("matches the network failures requestUrl reports", () => {
    for (const msg of [
      "net::ERR_INTERNET_DISCONNECTED",
      "Error: ERR_NAME_NOT_RESOLVED",
      "net::ERR_CONNECTION_REFUSED",
      "net::ERR_CONNECTION_TIMED_OUT",
      "TypeError: Failed to fetch",
      "TypeError: Load failed",
      "NetworkError when attempting to fetch resource.",
      "getaddrinfo ENOTFOUND todo.example.com",
      "connect ECONNREFUSED 127.0.0.1:8080",
      "socket hang up",
    ]) {
      expect(isNetworkError(msg), msg).toBe(true);
    }
  });

  it("does not match server refusals (they must never be queued)", () => {
    for (const msg of [
      "OpenTodo API 401: invalid token",
      "OpenTodo API 400: title is required",
      "OpenTodo API 404: not found",
      "OpenTodo API 409: idempotency_conflict",
    ]) {
      expect(isNetworkError(msg), msg).toBe(false);
    }
  });
});

/** Minimal stand-in for OpenTodoAPI: records calls, can be switched offline. */
function fakeApi() {
  const state = {
    offline: false,
    /**
     * What every call throws. An ApiError for a status, but the API also
     * throws a plain Error (a 2xx whose body is not JSON, see api.ts), which
     * classifyError reads from its message.
     */
    failure: null as Error | null,
    createCalls: [] as Array<{ payload: Partial<Task> & { title: string }; key?: string }>,
    updateCalls: [] as Array<{ id: string; patch: Partial<Task> }>,
    deleteCalls: [] as string[],
    getCalls: [] as string[],
    /** What the server holds, per task id (a stub is made up when unknown). */
    tasks: new Map<string, Task>(),
    /** Fail one specific call (kind, task id) instead of every one. */
    failureFor: null as null | ((kind: string, id?: string) => ApiError | null),
    /** Ops the next exchange reports (empty by default). */
    ops: [] as SyncOp[],
  };
  const fails = (kind: "create" | "update" | "delete" | "get", id?: string) => {
    if (state.offline) throw new Error("net::ERR_INTERNET_DISCONNECTED");
    if (state.failure) throw state.failure;
    const specific = state.failureFor?.(kind, id);
    if (specific) throw specific;
  };
  const api = {
    state,
    sync: async () => ({
      applied: 0,
      duplicates: 0,
      ops: state.ops,
      cursor: 7,
      hasMore: false,
      serverTime: 1,
    }),
    createTask: async (payload: Partial<Task> & { title: string }, key?: string): Promise<Task> => {
      state.createCalls.push({ payload, key });
      fails("create");
      const created: Task = {
        id: `srv-${key}`,
        title: payload.title,
        project_id: payload.project_id ?? null,
        priority: payload.priority ?? 4,
        due: payload.due ?? null,
        labels: payload.labels ?? [],
        completed_at: null,
        deleted_at: null,
        created_at: 2,
      };
      state.tasks.set(created.id, created);
      return { ...created };
    },
    updateTask: async (id: string, patch: Partial<Task>): Promise<Task> => {
      // Copie : le payload d'une op en file est mute apres coup (une edition
      // qui se glisse dedans), ce qui fausserait ce qui a vraiment ete envoye.
      state.updateCalls.push({ id, patch: { ...patch } });
      fails("update", id);
      const current = state.tasks.get(id) ?? {
        id,
        title: "Server title",
        project_id: null,
        priority: 4,
        due: null,
        labels: [],
        completed_at: null,
        deleted_at: null,
        created_at: 1,
      };
      const updated = { ...current, ...patch };
      state.tasks.set(id, updated);
      return { ...updated };
    },
    deleteTask: async (id: string): Promise<void> => {
      state.deleteCalls.push(id);
      fails("delete", id);
      state.tasks.delete(id);
    },
    getTask: async (id: string): Promise<Task> => {
      state.getCalls.push(id);
      fails("get", id);
      const current = state.tasks.get(id);
      if (!current) throw new ApiError(404, "OpenTodo API 404: not found");
      return { ...current };
    },
  };
  return api;
}

/**
 * A task that exists on the server and in the engine, as after an initial
 * load: the starting point of an offline edit.
 */
function seed(
  api: ReturnType<typeof fakeApi>,
  engine: SyncEngine,
  task: Partial<Task> & { id: string },
): Task {
  const full: Task = {
    title: "Milk",
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: 1,
    ...task,
  };
  api.state.tasks.set(full.id, { ...full });
  engine.tasks.set(full.id, full);
  return full;
}

function makeEngine(api: ReturnType<typeof fakeApi>, initialOutbox: OutboxOp[] = []) {
  const events = {
    outbox: [] as OutboxOp[][],
    errors: [] as Array<{ item: OutboxOp; message: string; title: string }>,
    sent: [] as number[],
  };
  const engine = new SyncEngine(api as unknown as OpenTodoAPI, {
    pollInterval: 30_000,
    initialOutbox,
    onOutboxChange: (ops) => events.outbox.push(ops),
    onOutboxError: (item, message, title) => events.errors.push({ item, message, title }),
    onOutboxSent: (count) => events.sent.push(count),
  });
  return { engine, events };
}

describe("SyncEngine offline outbox", () => {
  it("queues a creation when the server is unreachable and shows a placeholder", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const task = await engine.pushCreateTask({ title: "Milk" });

    expect(task.pending).toBe(true);
    expect(task.title).toBe("Milk");
    expect(engine.tasks.has(task.id)).toBe(true);
    expect(events.outbox).toHaveLength(1);
    expect(events.outbox[0]).toHaveLength(1);
    expect(events.outbox[0][0].payload.title).toBe("Milk");
  });

  it("throws (and queues nothing) on a server refusal", async () => {
    const api = fakeApi();
    api.state.failure = new ApiError(401, "OpenTodo API 401: invalid token");
    const { engine, events } = makeEngine(api);

    await expect(engine.pushCreateTask({ title: "Milk" })).rejects.toThrow(/401/);
    expect(events.outbox).toHaveLength(0);
    expect(engine.tasks.size).toBe(0);
  });

  it("queues a subtask too (same path as a task)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);

    const subtask = await engine.pushCreateSubtask("parent-1", "Sub", {
      projectId: "p1",
      due: null,
    });
    expect(subtask.pending).toBe(true);
    expect(subtask.parent_id).toBe("parent-1");
    expect(subtask.project_id).toBe("p1");
  });

  it("sends the labels typed in a subtask title", async () => {
    const api = fakeApi();
    const { engine } = makeEngine(api);

    await engine.pushCreateSubtask("parent-1", "Sub", {
      projectId: "p1",
      due: null,
      labels: ["l1", "l2"],
    });

    const payload = api.state.createCalls[0].payload;
    expect(payload.labels).toEqual(["l1", "l2"]);
    expect(payload.parent_id).toBe("parent-1");
    expect(payload.project_id).toBe("p1");

    // No labels typed: the field is left out of the request.
    api.state.createCalls.length = 0;
    await engine.pushCreateSubtask("parent-1", "Solo", { projectId: null, due: null });
    expect(api.state.createCalls[0].payload.labels).toBeUndefined();
  });

  it("replays the queue on the next successful sync, with the same key", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const pending = await engine.pushCreateTask({ title: "Milk" });
    const queuedKey = api.state.createCalls[0].key;
    expect(queuedKey).toBeTruthy();

    api.state.offline = false;
    await engine.refresh();

    // Replayed with the very same Idempotency-Key
    expect(api.state.createCalls).toHaveLength(2);
    expect(api.state.createCalls[1].key).toBe(queuedKey);

    // Placeholder gone, real task in the store
    expect(engine.tasks.has(pending.id)).toBe(false);
    expect(engine.tasks.has(`srv-${queuedKey}`)).toBe(true);
    expect(events.sent).toEqual([1]);
    expect(events.outbox[events.outbox.length - 1]).toEqual([]);
  });

  it("keeps the queue untouched while still offline", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    await engine.pushCreateTask({ title: "Milk" });
    await engine.refresh();

    expect(engine.tasks.has(PENDING_ID_PREFIX + api.state.createCalls[0].key)).toBe(true);
    expect(events.errors).toHaveLength(0);
    expect(events.sent).toEqual([]);
  });

  it("drops a queued creation the server refuses, and reports it", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const pending = await engine.pushCreateTask({ title: "Milk" });
    api.state.offline = false;
    api.state.failure = new ApiError(400, "OpenTodo API 400: title is required");
    await engine.refresh();

    expect(events.errors).toHaveLength(1);
    expect(events.errors[0].message).toMatch(/400/);
    expect(events.errors[0].item.payload.title).toBe("Milk");
    expect(engine.tasks.has(pending.id)).toBe(false);
    expect(events.outbox[events.outbox.length - 1]).toEqual([]);
    expect(events.sent).toEqual([]);
  });

  it("keeps the whole queue when the token is refused (401)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const milk = await engine.pushCreateTask({ title: "Milk" });
    const bread = await engine.pushCreateTask({ title: "Bread" });
    api.state.offline = false;
    api.state.failure = new ApiError(401, "OpenTodo API 401: invalid token");
    await engine.refresh();

    // A bad token is not the item's fault: nothing is dropped or reported,
    // and both placeholders stay until the user fixes the token.
    expect(events.errors).toHaveLength(0);
    expect(events.sent).toEqual([]);
    expect(engine.tasks.has(milk.id)).toBe(true);
    expect(engine.tasks.has(bread.id)).toBe(true);
    // One offline attempt per creation, then the flush retries only the first
    // item before the 401 stops the loop.
    const milkKey = milk.id.slice("pending:".length);
    const breadKey = bread.id.slice("pending:".length);
    expect(api.state.createCalls.map((c) => c.key)).toEqual([milkKey, breadKey, milkKey]);
  });

  it("keeps the queue when the server answers 5xx (transient, not an item fault)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const pending = await engine.pushCreateTask({ title: "Milk" });
    api.state.offline = false;
    api.state.failure = new ApiError(502, "OpenTodo API 502: Bad Gateway");
    await engine.refresh();

    // Like a network failure: nothing is dropped, nothing is reported.
    expect(events.errors).toHaveLength(0);
    expect(events.sent).toEqual([]);
    expect(engine.tasks.has(pending.id)).toBe(true);
    // The replay stopped at the first 5xx (one offline attempt + one replay)
    expect(api.state.createCalls).toHaveLength(2);
  });

  it("queues a creation that hits a 5xx instead of losing it", async () => {
    const api = fakeApi();
    api.state.failure = new ApiError(503, "OpenTodo API 503: Service Unavailable");
    const { engine, events } = makeEngine(api);

    const task = await engine.pushCreateTask({ title: "Bread" });

    expect(task.pending).toBe(true);
    expect(engine.tasks.has(task.id)).toBe(true);
    expect(events.outbox).toHaveLength(1);
    expect(events.outbox[0]).toHaveLength(1);
    expect(events.outbox[0][0].payload.title).toBe("Bread");
  });

  it("queues a creation that hits a 429 or a 408 instead of losing it", async () => {
    // "Not now" is not "this request is wrong": the op waits in the queue.
    for (const status of [429, 408]) {
      const api = fakeApi();
      api.state.failure = new ApiError(status, `OpenTodo API ${status}: not now`);
      const { engine, events } = makeEngine(api);

      const task = await engine.pushCreateTask({ title: "Bread" });

      expect(task.pending).toBe(true);
      expect(events.outbox).toHaveLength(1);
      expect(events.errors).toHaveLength(0);
    }
  });

  it("keeps a queued op when the replay is rate limited", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const pending = await engine.pushCreateTask({ title: "Milk" });
    api.state.offline = false;
    api.state.failure = new ApiError(429, "OpenTodo API 429: rate limited");
    await engine.refresh();

    // Like a 5xx: nothing is dropped, nothing is reported as a refusal.
    expect(events.errors).toHaveLength(0);
    expect(engine.tasks.has(pending.id)).toBe(true);
    expect(api.state.createCalls).toHaveLength(2);
  });

  it("queues a creation when a captive portal answers 200 with a non-JSON body", async () => {
    const api = fakeApi();
    api.state.failure = new Error(
      "OpenTodo API 200: invalid response: body is not JSON",
    );
    const { engine, events } = makeEngine(api);

    const task = await engine.pushCreateTask({ title: "Bread" });

    expect(task.pending).toBe(true);
    expect(events.outbox).toHaveLength(1);
    expect(events.errors).toHaveLength(0);
  });

  it("restores the queued creations at startup and keeps them out of the cache", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const queued: OutboxOp[] = [
      { id: "k1", kind: "create", payload: { title: "From yesterday" }, createdAt: 10 },
    ];
    const { engine } = makeEngine(api, queued);

    expect(engine.tasks.has(PENDING_ID_PREFIX + "k1")).toBe(true);
    // The disk cache holds server truth only: pending rows come back from
    // the outbox itself.
    expect(engine.snapshot().tasks.some((t) => t.pending)).toBe(false);
    expect(engine.snapshot().tasks).toHaveLength(0);
  });

  it("replays a restored queue without duplicating it in the cache", async () => {
    const api = fakeApi();
    const queued: OutboxOp[] = [
      { id: "k1", kind: "create", payload: { title: "One" }, createdAt: 10 },
      { id: "k2", kind: "create", payload: { title: "Two" }, createdAt: 11 },
    ];
    const { engine, events } = makeEngine(api, queued);

    await engine.refresh();

    expect(events.sent).toEqual([2]);
    expect(engine.tasks.has(PENDING_ID_PREFIX + "k1")).toBe(false);
    expect(engine.tasks.has("srv-k1")).toBe(true);
    expect(engine.tasks.has("srv-k2")).toBe(true);
    expect(engine.snapshot().tasks.map((t) => t.id).sort()).toEqual(["srv-k1", "srv-k2"]);
  });

  it("counts the queued creations (settings counter)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);

    expect(engine.pendingCount).toBe(0);
    await engine.pushCreateTask({ title: "Milk" });
    await engine.pushCreateTask({ title: "Bread" });
    expect(engine.pendingCount).toBe(2);

    api.state.offline = false;
    await engine.refresh();
    expect(engine.pendingCount).toBe(0);
  });

  it("dropOutboxItem removes the entry and its pending row", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const milk = await engine.pushCreateTask({ title: "Milk" });
    const bread = await engine.pushCreateTask({ title: "Bread" });

    engine.dropOutboxItem(milk.id);

    expect(engine.tasks.has(milk.id)).toBe(false);
    expect(engine.tasks.has(bread.id)).toBe(true);
    expect(engine.pendingCount).toBe(1);
    expect(events.outbox[events.outbox.length - 1].map((i) => i.payload.title)).toEqual(["Bread"]);

    // Dropped for good: the next replay sends only what is left.
    api.state.offline = false;
    await engine.refresh();
    const replayed = api.state.createCalls.slice(-1)[0];
    expect(replayed.payload.title).toBe("Bread");
    // The dropped one never got a server task.
    expect(engine.tasks.has("srv-" + milk.id.slice(PENDING_ID_PREFIX.length))).toBe(false);
    expect(engine.pendingCount).toBe(0);
  });

  it("dropOutboxItem takes the queued subtasks of that creation with it", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);

    const parent = await engine.pushCreateTask({ title: "Courses" });
    const child = await engine.pushCreateSubtask(parent.id, "Lait", {
      projectId: null,
      due: null,
    });
    const grandchild = await engine.pushCreateSubtask(child.id, "Demi-ecreme", {
      projectId: null,
      due: null,
    });
    const other = await engine.pushCreateTask({ title: "Autre" });
    // An edit queued against the pending row, to pin the older rule too.
    await engine.pushUpdateTask(parent.id, { priority: 2 });

    expect(engine.pendingCount).toBe(5);

    engine.dropOutboxItem(parent.id);

    // A creation queued under a row that is gone would be replayed with a
    // parent id that never exists (400, parent not found): the whole queued
    // subtree goes with the cancelled creation.
    expect(engine.tasks.has(parent.id)).toBe(false);
    expect(engine.tasks.has(child.id)).toBe(false);
    expect(engine.tasks.has(grandchild.id)).toBe(false);
    expect(engine.tasks.has(other.id)).toBe(true);
    expect(engine.pendingCount).toBe(1);

    // Replaying sends the untouched task only, and no POST carries a
    // pending parent id. (The offline attempts are recorded too: start clean.)
    api.state.createCalls.length = 0;
    api.state.offline = false;
    await engine.refresh();
    expect(api.state.createCalls.map((c) => c.payload.title)).toEqual(["Autre"]);
    expect(api.state.createCalls[0].payload.parent_id).toBeUndefined();
  });

  it("dropOutboxItem ignores an id that is not queued", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    await engine.pushCreateTask({ title: "Milk" });
    const before = events.outbox.length;

    engine.dropOutboxItem("pending:not-a-key");
    engine.dropOutboxItem("srv-1");

    expect(engine.pendingCount).toBe(1);
    // No change, so no persistence callback.
    expect(events.outbox).toHaveLength(before);
  });

  it("dropping the item being replayed keeps the rest of the queue", async () => {
    const api = fakeApi();
    const queued: OutboxOp[] = [
      { id: "k1", kind: "create", payload: { title: "One" }, createdAt: 10 },
      { id: "k2", kind: "create", payload: { title: "Two" }, createdAt: 11 },
    ];
    // Hold the first create so the user can drop it mid-flight: the queue
    // used to be shifted by position, which then removed the *next* item.
    let entered: () => void = () => {};
    let release: () => void = () => {};
    const started = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const original = api.createTask;
    api.createTask = async (payload, key) => {
      entered();
      await gate;
      return original(payload, key);
    };
    const { engine } = makeEngine(api, queued);

    const flush = engine.refresh();
    await started;
    engine.dropOutboxItem(PENDING_ID_PREFIX + "k1");
    release();
    await flush;

    // "Two" was still sent, and the task the server created for "One" is in
    // the store (the POST could not be recalled).
    expect(api.state.createCalls.map((c) => c.payload.title)).toEqual(["One", "Two"]);
    expect(engine.tasks.has("srv-k2")).toBe(true);
    expect(engine.tasks.has("srv-k1")).toBe(true);
    expect(engine.pendingCount).toBe(0);
  });
});

describe("SyncEngine offline outbox: updates and deletes", () => {
  it("queues a completion made offline and applies it locally", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    const task = seed(api, engine, { id: "srv-1" });

    const outcome = await engine.pushCompleteTask("srv-1");

    expect(outcome).toBe("queued");
    expect(task.completed_at).toBeGreaterThan(0);
    expect(task.queued).toBe(true);
    expect(engine.pendingCount).toBe(1);
    const op = events.outbox[events.outbox.length - 1][0];
    expect(op).toMatchObject({ kind: "update", taskId: "srv-1" });
    expect(op.payload.completed_at).toBeGreaterThan(0);
  });

  it("replays a queued update on the next successful sync", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1" });
    await engine.pushCompleteTask("srv-1");

    api.state.offline = false;
    await engine.refresh();

    expect(api.state.updateCalls).toHaveLength(2);
    expect(api.state.updateCalls[1].id).toBe("srv-1");
    expect(api.state.updateCalls[1].patch.completed_at).toBeGreaterThan(0);
    expect(events.sent).toEqual([1]);
    expect(engine.pendingCount).toBe(0);
    const after = engine.tasks.get("srv-1")!;
    expect(after.completed_at).toBeGreaterThan(0);
    expect(after.queued).toBeUndefined();
  });

  it("folds every change of one task into a single queued patch", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    const task = seed(api, engine, { id: "srv-1" });

    await engine.pushCompleteTask("srv-1");
    await engine.pushUpdateTask("srv-1", { priority: 1 });
    await engine.pushReopenTask("srv-1");

    // One op, last value of each field (a PATCH sets what it names).
    expect(engine.pendingCount).toBe(1);
    const op = events.outbox[events.outbox.length - 1][0];
    expect(op.payload).toEqual({ completed_at: null, priority: 1 });
    expect(task.priority).toBe(1);
    expect(task.completed_at).toBeNull();

    api.state.offline = false;
    await engine.refresh();
    expect(api.state.updateCalls.at(-1)).toEqual({
      id: "srv-1",
      patch: { completed_at: null, priority: 1 },
    });
    expect(events.sent).toEqual([1]);
  });

  it("keeps a new change behind a queued one instead of overtaking it", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "srv-1" });
    await engine.pushUpdateTask("srv-1", { priority: 1 });

    // The connection is back, but the queue has not been replayed yet: a
    // PATCH sent now would be overwritten by the older queued one.
    api.state.offline = false;
    const outcome = await engine.pushUpdateTask("srv-1", { priority: 2 });

    expect(outcome).toBe("queued");
    expect(api.state.updateCalls).toHaveLength(1);
    expect(engine.pendingCount).toBe(1);

    await engine.refresh();
    expect(api.state.updateCalls.at(-1)).toEqual({ id: "srv-1", patch: { priority: 2 } });
    expect(api.state.tasks.get("srv-1")!.priority).toBe(2);

    // With nothing queued, the write goes straight to the server again.
    expect(await engine.pushUpdateTask("srv-1", { title: "New" })).toBe("sent");
    expect(api.state.tasks.get("srv-1")!.title).toBe("New");
  });

  it("sends the creation first, then the change with the server id", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const pending = await engine.pushCreateTask({ title: "Milk" });
    const outcome = await engine.pushCompleteTask(pending.id);

    expect(outcome).toBe("queued");
    expect(engine.pendingCount).toBe(2);
    const placeholder = engine.tasks.get(pending.id)!;
    expect(placeholder.completed_at).toBeGreaterThan(0);
    expect(placeholder.queued).toBe(true);

    api.state.offline = false;
    await engine.refresh();

    const key = api.state.createCalls[0].key;
    const serverId = `srv-${key}`;
    // POST first (same key as the failed attempt), then PATCH on its id.
    expect(api.state.createCalls.map((c) => c.key)).toEqual([key, key]);
    expect(api.state.updateCalls).toHaveLength(1);
    expect(api.state.updateCalls[0].id).toBe(serverId);
    expect(api.state.updateCalls[0].patch.completed_at).toBeGreaterThan(0);

    expect(engine.tasks.has(pending.id)).toBe(false);
    const real = engine.tasks.get(serverId)!;
    expect(real.completed_at).toBeGreaterThan(0);
    expect(real.queued).toBeUndefined();
    expect(engine.pendingCount).toBe(0);
    expect(events.sent).toEqual([2]);
  });

  it("keeps the temporary id resolved when the queue has to wait again", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);
    const pending = await engine.pushCreateTask({ title: "Milk" });
    await engine.pushUpdateTask(pending.id, { title: "Milk!" });

    // The POST goes through, the PATCH that follows hits a 502: the queue
    // waits again, and the op behind must now name the server id.
    api.state.offline = false;
    api.state.failureFor = (kind) =>
      kind === "update" ? new ApiError(502, "OpenTodo API 502: Bad Gateway") : null;
    await engine.refresh();

    const key = api.state.createCalls[0].key;
    const serverId = `srv-${key}`;
    expect(engine.pendingCount).toBe(1);
    expect(engine.tasks.has(pending.id)).toBe(false);
    expect(engine.tasks.has(serverId)).toBe(true);

    api.state.failureFor = null;
    await engine.refresh();
    expect(api.state.updateCalls.at(-1)).toEqual({ id: serverId, patch: { title: "Milk!" } });
    expect(engine.pendingCount).toBe(0);
    expect(engine.tasks.get(serverId)!.title).toBe("Milk!");
  });

  it("points a queued subtask at the server id of its queued parent", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);

    const parent = await engine.pushCreateTask({ title: "Parent" });
    const child = await engine.pushCreateSubtask(parent.id, "Child", { projectId: null, due: null });

    expect(child.pending).toBe(true);
    expect(child.parent_id).toBe(parent.id);
    // Nothing was even attempted for the child: it cannot go before its parent.
    expect(api.state.createCalls.map((c) => c.payload.title)).toEqual(["Parent"]);

    api.state.offline = false;
    await engine.refresh();

    const serverId = `srv-${parent.id.slice(PENDING_ID_PREFIX.length)}`;
    const childCalls = api.state.createCalls.filter((c) => c.payload.title === "Child");
    expect(childCalls).toHaveLength(1);
    expect(childCalls[0].payload.parent_id).toBe(serverId);
    expect(engine.pendingCount).toBe(0);
  });

  it("queues a deletion and hides the row right away", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1" });

    const outcome = await engine.pushDeleteTask("srv-1");

    expect(outcome).toBe("queued");
    expect(engine.tasks.has("srv-1")).toBe(false);
    expect(engine.pendingCount).toBe(1);
    expect(events.outbox[events.outbox.length - 1][0]).toMatchObject({
      kind: "delete",
      taskId: "srv-1",
    });

    api.state.offline = false;
    await engine.refresh();
    expect(api.state.deleteCalls).toEqual(["srv-1", "srv-1"]);
    expect(engine.pendingCount).toBe(0);
    expect(events.sent).toEqual([1]);
  });

  it("drops the queued changes of a task when its deletion goes through", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "srv-1" });
    await engine.pushUpdateTask("srv-1", { priority: 1 });

    // Back online, but the queued patch has not been replayed yet.
    api.state.offline = false;
    await engine.pushDeleteTask("srv-1");

    expect(api.state.deleteCalls).toEqual(["srv-1"]);
    expect(engine.pendingCount).toBe(0);
    expect(engine.tasks.has("srv-1")).toBe(false);
  });

  it("deleting a queued creation cancels it without sending anything", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    const pending = await engine.pushCreateTask({ title: "Milk" });
    await engine.pushCompleteTask(pending.id);
    expect(engine.pendingCount).toBe(2);

    const outcome = await engine.pushDeleteTask(pending.id);

    expect(outcome).toBe("sent");
    expect(engine.pendingCount).toBe(0);
    expect(engine.tasks.has(pending.id)).toBe(false);
    expect(events.outbox[events.outbox.length - 1]).toEqual([]);

    api.state.offline = false;
    await engine.refresh();
    // Only the failed offline POST was ever attempted: no create, no delete.
    expect(api.state.createCalls).toHaveLength(1);
    expect(api.state.deleteCalls).toEqual([]);
  });

  it("drops an op the server refuses with a 404, reports it, and goes on", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Gone elsewhere" });
    seed(api, engine, { id: "srv-2", title: "Still there" });
    await engine.pushUpdateTask("srv-1", { priority: 1 });
    await engine.pushUpdateTask("srv-2", { priority: 1 });

    api.state.offline = false;
    api.state.failureFor = (kind, id) =>
      kind === "update" && id === "srv-1" ? new ApiError(404, "OpenTodo API 404: not found") : null;
    await engine.refresh();

    // The refused op is dropped and reported with the task title; the next
    // one is sent in the same pass.
    expect(events.errors).toHaveLength(1);
    expect(events.errors[0].message).toMatch(/404/);
    expect(events.errors[0].title).toBe("Gone elsewhere");
    expect(engine.pendingCount).toBe(0);
    expect(events.sent).toEqual([1]);
    expect(api.state.tasks.get("srv-2")!.priority).toBe(1);
  });

  it("takes the server's version back when a queued edit is refused", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Milk", priority: 4 });
    await engine.pushUpdateTask("srv-1", { priority: 1 });
    // The optimistic value is what the blocks (and the cache) show meanwhile.
    expect(engine.tasks.get("srv-1")!.priority).toBe(1);

    api.state.offline = false;
    api.state.failureFor = (kind) =>
      kind === "update" ? new ApiError(400, "OpenTodo API 400: invalid_input") : null;
    await engine.refresh();

    expect(events.errors).toHaveLength(1);
    // The refused change is gone instead of staying on the task for good.
    expect(api.state.getCalls).toEqual(["srv-1"]);
    expect(engine.tasks.get("srv-1")!.priority).toBe(4);
    expect(engine.tasks.get("srv-1")!.queued).toBeUndefined();
  });

  it("drops the task from the maps when the server no longer has it", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Gone elsewhere" });
    await engine.pushUpdateTask("srv-1", { priority: 1 });

    api.state.offline = false;
    api.state.failureFor = (kind) =>
      kind === "update" ? new ApiError(404, "OpenTodo API 404: not found") : null;
    api.state.tasks.delete("srv-1");
    await engine.refresh();

    expect(events.errors).toHaveLength(1);
    expect(engine.tasks.has("srv-1")).toBe(false);
  });

  it("brings a task back when the server refused its queued deletion", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Milk" });
    await engine.pushDeleteTask("srv-1");
    expect(engine.tasks.has("srv-1")).toBe(false);

    api.state.offline = false;
    api.state.failureFor = (kind) =>
      kind === "delete" ? new ApiError(409, "OpenTodo API 409: conflict") : null;
    await engine.refresh();

    expect(events.errors).toHaveLength(1);
    expect(engine.tasks.get("srv-1")?.title).toBe("Milk");
    expect(engine.tasks.get("srv-1")?.queued).toBeUndefined();
  });

  it("nomme la tache dans la notice d'une suppression refusee, meme sans GET de restauration (B101)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Pain de mie" });
    await engine.pushDeleteTask("srv-1");
    // La ligne a deja quitte les cartes : le titre n'est plus dans le store.
    expect(engine.tasks.has("srv-1")).toBe(false);

    api.state.offline = false;
    // Refus definitif de la suppression, et le GET qui devrait rapporter la
    // tache est refuse lui aussi : le titre ne peut venir que de l'op.
    api.state.failureFor = (kind) =>
      kind === "delete" || kind === "get"
        ? new ApiError(403, "OpenTodo API 403: forbidden", "forbidden")
        : null;
    await engine.refresh();

    expect(events.errors).toHaveLength(1);
    expect(events.errors[0].title).toBe("Pain de mie");
    expect(engine.pendingCount).toBe(0);
  });

  it("keeps a queued deletion when the server only refuses the update token", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1" });
    await engine.pushDeleteTask("srv-1");

    api.state.offline = false;
    api.state.failure = new ApiError(401, "OpenTodo API 401: invalid token");
    await engine.refresh();

    expect(events.errors).toHaveLength(0);
    expect(engine.pendingCount).toBe(1);
    expect(engine.tasks.has("srv-1")).toBe(false);
  });

  it("restores queued updates and deletions on top of the cached tasks", () => {
    const api = fakeApi();
    const task = (id: string, title: string): Task => ({
      id,
      title,
      project_id: null,
      priority: 4,
      due: null,
      labels: [],
      completed_at: null,
      deleted_at: null,
      created_at: 1,
    });
    const engine = new SyncEngine(api as unknown as OpenTodoAPI, {
      pollInterval: 30_000,
      initialOutbox: [
        { id: "u1", kind: "update", taskId: "srv-1", payload: { completed_at: 99, priority: 1 }, createdAt: 1 },
        { id: "d1", kind: "delete", taskId: "srv-2", payload: {}, createdAt: 2 },
      ],
      initialCache: {
        savedAt: 1,
        tasks: [task("srv-1", "Milk"), task("srv-2", "Bread")],
        projects: [],
        labels: [],
        sections: [],
      },
    });

    const kept = engine.tasks.get("srv-1")!;
    expect(kept.completed_at).toBe(99);
    expect(kept.priority).toBe(1);
    expect(kept.queued).toBe(true);
    expect(engine.tasks.has("srv-2")).toBe(false);

    // The disk cache keeps server truth: the local flags stay out of it (they
    // are recomputed from the queue on the next startup).
    const snap = engine.snapshot();
    expect(snap.tasks).toHaveLength(1);
    expect(snap.tasks[0].queued).toBeUndefined();
    expect(snap.tasks[0].pending).toBeUndefined();
  });
});

describe("SyncEngine collaborator cascades", () => {
  it("completes a parent's open descendants with it, all at one timestamp", async () => {
    const api = fakeApi();
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "p", title: "Parent" });
    seed(api, engine, { id: "c1", title: "Child", parent_id: "p" });
    seed(api, engine, { id: "c2", title: "Grandchild", parent_id: "c1" });
    seed(api, engine, { id: "done", title: "Done", parent_id: "p", completed_at: 5 });

    const outcome = await engine.pushCompleteTask("p");

    expect(outcome).toBe("sent");
    const ids = api.state.updateCalls.map((c) => c.id);
    expect(ids[0]).toBe("p"); // the clicked task goes first
    expect(ids).toContain("c1");
    expect(ids).toContain("c2");
    expect(ids).not.toContain("done"); // already completed: left alone
    const stamps = api.state.updateCalls.map((c) => c.patch.completed_at);
    expect(new Set(stamps).size).toBe(1);
    expect(engine.tasks.get("c2")!.completed_at).not.toBeNull();
  });

  it("queues the descendants' completion too when the server is unreachable", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "p" });
    seed(api, engine, { id: "c1", parent_id: "p" });

    const outcome = await engine.pushCompleteTask("p");

    expect(outcome).toBe("queued");
    expect(engine.pendingCount).toBe(2);
    expect(engine.tasks.get("c1")!.completed_at).not.toBeNull();
    expect(engine.tasks.get("c1")!.queued).toBe(true);
  });

  it("deletes a parent with its whole subtree, deepest first", async () => {
    const api = fakeApi();
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "p" });
    seed(api, engine, { id: "c1", parent_id: "p" });
    seed(api, engine, { id: "c2", parent_id: "c1" });
    seed(api, engine, { id: "other" });

    const outcome = await engine.pushDeleteTask("p");

    expect(outcome).toBe("sent");
    expect(api.state.deleteCalls).toEqual(["c2", "c1", "p"]);
    expect(engine.tasks.has("p")).toBe(false);
    expect(engine.tasks.has("c1")).toBe(false);
    expect(engine.tasks.has("c2")).toBe(false);
    expect(engine.tasks.has("other")).toBe(true);
  });

  it("keeps deleting when one task of the subtree is already gone (404)", async () => {
    const api = fakeApi();
    api.state.failureFor = (kind, id) =>
      kind === "delete" && id === "c1" ? new ApiError(404, "OpenTodo API 404: not found") : null;
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "p" });
    seed(api, engine, { id: "c1", parent_id: "p" });

    const outcome = await engine.pushDeleteTask("p");

    expect(outcome).toBe("sent");
    expect(api.state.deleteCalls).toEqual(["c1", "p"]);
    expect(engine.tasks.has("p")).toBe(false);
    expect(engine.tasks.has("c1")).toBe(false);
  });

  it("announces the queue when a 404 deletion drops the queued edits of that task", async () => {
    // Without the callback the op left memory but stayed in state.outbox, to
    // come back at the next start and be replayed against a task that is gone.
    const api = fakeApi();
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "t1" });
    api.state.offline = true;
    await engine.pushCompleteTask("t1");
    api.state.offline = false;
    api.state.failureFor = (kind, id) =>
      kind === "delete" && id === "t1" ? new ApiError(404, "OpenTodo API 404: not found") : null;
    const before = events.outbox.length;

    const outcome = await engine.pushDeleteTask("t1");

    expect(outcome).toBe("sent");
    expect(events.outbox.length).toBeGreaterThan(before);
    expect(events.outbox[events.outbox.length - 1]).toEqual([]);
  });

  it("cancels a queued subtask creation instead of sending a DELETE on its pending id", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "p" });
    const child = await engine.pushCreateSubtask("p", "Sub", { projectId: null, due: null });
    expect(child.pending).toBe(true);

    api.state.offline = false;
    const outcome = await engine.pushDeleteTask("p");

    expect(outcome).toBe("sent");
    expect(api.state.deleteCalls).toEqual(["p"]); // nothing sent for the pending id
    expect(engine.pendingCount).toBe(0); // the queued creation is gone
    expect(engine.tasks.has("p")).toBe(false);
  });
});

// Conformité API 1.32 (28/12/2026) : la purge côté serveur emporte les opérations
// en file de la tâche disparue.
describe("OutboxQueue.dropTask", () => {
  it("drops the queued updates and the queued deletion of one task, nothing else", () => {
    const seen: OutboxOp[][] = [];
    const queue = new OutboxQueue();
    queue.onChange((ops) => seen.push(ops));
    queue.enqueueCreate({ title: "Milk" }, "k1");
    queue.enqueueUpdate("srv-1", { title: "edited" });
    queue.enqueueDelete("srv-3");
    queue.enqueueUpdate("srv-4", { title: "edited too" });
    const before = seen.length;

    expect(queue.dropTask("srv-1")).toBe(true);
    expect(queue.content.map((op) => op.taskId ?? "create")).toEqual(["create", "srv-3", "srv-4"]);
    expect(seen.length).toBe(before + 1);

    expect(queue.dropTask("srv-3")).toBe(true);
    expect(queue.content.map((op) => op.taskId ?? "create")).toEqual(["create", "srv-4"]);

    // Nothing left for that task: no notification.
    const after = seen.length;
    expect(queue.dropTask("srv-1")).toBe(false);
    expect(seen.length).toBe(after);
  });
});

describe("file hors ligne : cas limites (revue du 28/12)", () => {
  it("une creation refusee emporte la sous-tache en file derriere elle (B61)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);

    const parent = await engine.pushCreateTask({ title: "Parent" });
    const child = await engine.pushCreateSubtask(parent.id, "Enfant", {
      projectId: null,
      due: null,
    });
    expect(engine.pendingCount).toBe(2);

    api.state.offline = false;
    api.state.failure = new ApiError(400, "OpenTodo API 400: refus");
    await engine.refresh();

    // Une seule notice (le parent refuse), et la sous-tache ne part pas
    // pointer sur un pending: mort.
    expect(events.errors).toHaveLength(1);
    expect(events.errors[0].item.payload.title).toBe("Parent");
    expect(engine.pendingCount).toBe(0);
    expect(engine.tasks.has(parent.id)).toBe(false);
    expect(engine.tasks.has(child.id)).toBe(false);
  });

  it("une suppression rejouee qui repond 404 n'est pas annoncee comme un echec (B62)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1" });
    await engine.pushDeleteTask("srv-1");

    api.state.offline = false;
    api.state.failureFor = (kind, id) =>
      kind === "delete" && id === "srv-1" ? new ApiError(404, "OpenTodo API 404: not found") : null;
    await engine.refresh();

    // Comme deleteOne : deja supprimee la-bas, la suppression est faite.
    expect(events.errors).toHaveLength(0);
    expect(events.sent).toEqual([1]);
    expect(engine.pendingCount).toBe(0);
    expect(engine.tasks.has("srv-1")).toBe(false);
  });

  it("une op arrivee apres une suppression en file ne laisse pas de ligne vide (B60)", async () => {
    const api = fakeApi();
    const { engine } = makeEngine(api, [
      { id: "d1", kind: "delete", taskId: "srv-1", payload: {}, createdAt: 1 },
    ]);
    // La suppression ne part pas encore (reseau), et une op pour la meme
    // tache arrive par la synchro (autre appareil).
    api.state.failureFor = (kind) =>
      kind === "delete" ? new ApiError(0, "net::ERR_INTERNET_DISCONNECTED") : null;
    api.state.ops = [
      { id: "o1", entity: "task", entityId: "srv-1", field: "title", value: "revenu", ts: 2, device: "phone" },
    ];

    await engine.refresh();

    expect(engine.tasks.has("srv-1")).toBe(false);
  });

  it("une edition faite pendant le rejeu d'une mise a jour n'est pas perdue (B53)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Titre" });
    await engine.pushUpdateTask("srv-1", { title: "Premier" });
    api.state.offline = false;
    // L'essai hors ligne a deja ete compte : on ne garde que le rejeu.
    api.state.updateCalls.length = 0;

    // Le serveur retient sa reponse au premier PATCH le temps qu'une seconde
    // edition arrive.
    const realUpdate = api.updateTask;
    let started!: () => void;
    let release!: () => void;
    const startedP = new Promise<void>((r) => { started = r; });
    const gate = new Promise<void>((r) => { release = r; });
    api.updateTask = async (id: string, patch: Partial<Task>) => {
      const out = await realUpdate(id, patch);
      if (patch.title === "Premier") {
        started();
        await gate;
      }
      return out;
    };

    const flush = engine.refresh();
    await startedP;
    // Pendant le vol, la seconde edition se glisse dans l'op en cours
    // (OutboxQueue.enqueueUpdate fusionne dans le payload en attente).
    await engine.pushUpdateTask("srv-1", { priority: 1 });
    release();
    await flush;

    // Elle part dans un second PATCH au lieu de disparaitre avec l'op.
    expect(api.state.updateCalls.map((c) => c.patch)).toEqual([
      { title: "Premier" },
      { priority: 1 },
    ]);
    expect(engine.pendingCount).toBe(0);
    expect(engine.tasks.get("srv-1")!.title).toBe("Premier");
    expect(engine.tasks.get("srv-1")!.priority).toBe(1);
  });

  it("envoie la priorite tapee dans le titre d'une sous-tache (B56)", async () => {
    const api = fakeApi();
    const { engine } = makeEngine(api);

    await engine.pushCreateSubtask("parent-1", "Sub", {
      projectId: "p1",
      due: null,
      priority: 1,
    });

    expect(api.state.createCalls[0].payload.priority).toBe(1);
  });
});

describe("file hors ligne : cycle de vie (revue du 29/12)", () => {
  it("une ancienne file n'ecrit rien sur le nouveau serveur (B73)", async () => {
    const api = fakeApi();
    // Deux creations en file : le premier POST part, l'utilisateur se
    // deconnecte et se reconnecte a un autre compte pendant qu'il volent
    // (l'objet API est partage, ses identifiants changent sous l'ancienne file).
    const queued: OutboxOp[] = [
      { id: "k1", kind: "create", payload: { title: "Un" }, createdAt: 10 },
      { id: "k2", kind: "create", payload: { title: "Deux" }, createdAt: 11 },
    ];
    const { engine } = makeEngine(api, queued);

    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const realCreate = api.createTask;
    api.createTask = async (payload, key) => {
      if (payload.title === "Un") {
        entered();
        await gate;
      }
      return realCreate(payload, key);
    };

    const flush = engine.refresh();
    await started;
    // restartSync() / disconnect() : stop() puis nouveaux identifiants.
    engine.stop();
    release();
    await flush;

    // L'op deja en vol ne peut pas etre rappelee ; la suivante n'est jamais
    // partie, elle serait partie sur le compte auquel on vient de se connecter.
    expect(api.state.createCalls.map((c) => c.payload.title)).toEqual(["Un"]);
    expect(engine.pendingCount).toBe(1);
  });

  it("une edition fusionnee pendant un PATCH refuse reste en file (B74)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Titre", priority: 4 });
    await engine.pushUpdateTask("srv-1", { title: "Premier" });
    api.state.offline = false;
    // L'essai hors ligne a deja ete compte : on ne garde que le rejeu.
    api.state.updateCalls.length = 0;
    // Le serveur retient sa reponse le temps qu'une seconde edition arrive,
    // puis refuse le PATCH (400).
    api.state.failureFor = (kind) =>
      kind === "update" ? new ApiError(400, "OpenTodo API 400: invalid_input") : null;
    const realUpdate = api.updateTask;
    let started!: () => void;
    let release!: () => void;
    const startedP = new Promise<void>((r) => { started = r; });
    const gate = new Promise<void>((r) => { release = r; });
    api.updateTask = async (id: string, patch: Partial<Task>) => {
      if (patch.title === "Premier") {
        started();
        await gate;
      }
      return realUpdate(id, patch);
    };

    const flush = engine.refresh();
    await startedP;
    // Pendant le vol, la priorite change : elle se glisse dans l'op en cours.
    await engine.pushUpdateTask("srv-1", { priority: 1 });
    release();
    await flush;

    // Une seule notice (le PATCH refuse). Le titre refuse est retire, mais la
    // priorite tapee pendant le vol reste en file au lieu de disparaitre avec
    // l'op.
    expect(events.errors).toHaveLength(1);
    expect(engine.pendingCount).toBe(1);
    expect(events.outbox[events.outbox.length - 1]).toHaveLength(1);
    expect(events.outbox[events.outbox.length - 1][0].payload).toEqual({ priority: 1 });
    const task = engine.tasks.get("srv-1")!;
    expect(task.title).toBe("Titre");
    expect(task.priority).toBe(1);
    expect(task.queued).toBe(true);
  });

  it("un 403 propre a une operation ne bloque plus la file (B75)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Projet partage" });
    await engine.pushUpdateTask("srv-1", { priority: 1 });
    await engine.pushCreateTask({ title: "Pain" });
    expect(engine.pendingCount).toBe(2);

    api.state.offline = false;
    // Un viewer du projet partage : l'API refuse cette ecriture par un
    // 403 forbidden, avec un jeton full par ailleurs valide.
    api.state.failureFor = (kind, id) =>
      kind === "update" && id === "srv-1"
        ? new ApiError(403, "OpenTodo API 403: forbidden", "forbidden")
        : null;
    await engine.refresh();

    // L'op refusee est abandonnee et annoncee, la creation derriere part.
    expect(events.errors).toHaveLength(1);
    expect(events.errors[0].message).toMatch(/403/);
    expect(events.errors[0].title).toBe("Projet partage");
    expect(events.sent).toEqual([1]);
    expect(api.state.createCalls.some((c) => c.payload.title === "Pain")).toBe(true);
    expect(engine.pendingCount).toBe(0);
  });

  it("un refus dont le GET de restauration echoue ne persiste pas la valeur refusee (B78)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine } = makeEngine(api);
    seed(api, engine, { id: "srv-1", title: "Titre" });
    await engine.pushUpdateTask("srv-1", { title: "Refuse" });
    api.state.offline = false;
    // Le PATCH est refuse pour de bon, puis le GET qui doit rapporter la
    // version du serveur echoue a son tour (panne).
    api.state.failureFor = (kind) =>
      kind === "update"
        ? new ApiError(400, "OpenTodo API 400: invalid_input")
        : kind === "get"
          ? new ApiError(500, "OpenTodo API 500: boom")
          : null;

    await engine.refresh();

    // La file est vide et la copie locale porte encore le titre refuse :
    // aucune op serveur ne viendra la corriger, donc elle sort du snapshot
    // du cache au lieu d'y etre ecrite.
    expect(engine.pendingCount).toBe(0);
    expect(engine.tasks.get("srv-1")!.title).toBe("Refuse");
    expect(engine.snapshot().tasks.some((t) => t.id === "srv-1")).toBe(false);

    // Le serveur repond de nouveau : le tick suivant restaure la version du
    // serveur et la tache revient dans le cache.
    api.state.failureFor = null;
    await engine.refresh();
    expect(api.state.getCalls).toEqual(["srv-1", "srv-1"]);
    expect(engine.tasks.get("srv-1")!.title).toBe("Titre");
    expect(engine.snapshot().tasks.some((t) => t.id === "srv-1")).toBe(true);
  });

  it("un 403 de portee (jeton read) garde la file entiere, sans notice (B75)", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const { engine, events } = makeEngine(api);
    seed(api, engine, { id: "srv-1" });
    await engine.pushUpdateTask("srv-1", { priority: 1 });
    await engine.pushCreateTask({ title: "Pain" });

    api.state.offline = false;
    api.state.failure = new ApiError(403, "OpenTodo API 403: read token", "insufficient_scope");
    await engine.refresh();

    // Le jeton ne peut rien ecrire : toutes les ops echoueraient pareil, la
    // file est gardee pour le jour ou l'utilisateur en met un autre.
    expect(events.errors).toHaveLength(0);
    expect(events.sent).toEqual([]);
    expect(engine.pendingCount).toBe(2);
  });
});
