import { describe, it, expect } from "vitest";
import { SyncEngine } from "../src/sync";
import { isNetworkError } from "../src/neterror";
import {
  normalizeOutbox,
  pendingTaskFromItem,
  pendingTaskId,
  isPendingTaskId,
  PENDING_ID_PREFIX,
} from "../src/outbox";
import type { OutboxItem, Task } from "../src/types";
import { ApiError } from "../src/api";
import type { OpenTodoAPI } from "../src/api";

describe("outbox helpers", () => {
  const item: OutboxItem = {
    id: "key-1",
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
    const task = pendingTaskFromItem(item);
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
    const task = pendingTaskFromItem({ id: "k", payload: { title: "Solo" }, createdAt: 5 });
    expect(task.project_id).toBeNull();
    expect(task.priority).toBe(4);
    expect(task.due).toBeNull();
    expect(task.labels).toEqual([]);
    expect(task.parent_id).toBeNull();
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
    failure: null as ApiError | null,
    createCalls: [] as Array<{ payload: Partial<Task> & { title: string }; key?: string }>,
  };
  const api = {
    state,
    sync: async () => ({
      applied: 0,
      duplicates: 0,
      ops: [],
      cursor: 7,
      hasMore: false,
      serverTime: 1,
    }),
    createTask: async (payload: Partial<Task> & { title: string }, key?: string): Promise<Task> => {
      state.createCalls.push({ payload, key });
      if (state.offline) throw new Error("net::ERR_INTERNET_DISCONNECTED");
      if (state.failure) throw state.failure;
      return {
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
    },
  };
  return api;
}

function makeEngine(api: ReturnType<typeof fakeApi>, initialOutbox: OutboxItem[] = []) {
  const events = {
    outbox: [] as OutboxItem[][],
    errors: [] as Array<{ item: OutboxItem; message: string }>,
    sent: [] as number[],
  };
  const engine = new SyncEngine(api as unknown as OpenTodoAPI, {
    pollInterval: 30_000,
    initialOutbox,
    onOutboxChange: (items) => events.outbox.push(items),
    onOutboxError: (item, message) => events.errors.push({ item, message }),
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

  it("restores the queued creations at startup and keeps them out of the cache", async () => {
    const api = fakeApi();
    api.state.offline = true;
    const queued: OutboxItem[] = [
      { id: "k1", payload: { title: "From yesterday" }, createdAt: 10 },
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
    const queued: OutboxItem[] = [
      { id: "k1", payload: { title: "One" }, createdAt: 10 },
      { id: "k2", payload: { title: "Two" }, createdAt: 11 },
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
    const queued: OutboxItem[] = [
      { id: "k1", payload: { title: "One" }, createdAt: 10 },
      { id: "k2", payload: { title: "Two" }, createdAt: 11 },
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
