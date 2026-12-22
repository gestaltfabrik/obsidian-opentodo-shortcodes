import { describe, it, expect } from "vitest";
import { SyncEngine } from "../src/sync";
import { createTokenEntity } from "../src/tokencreate";
import { ApiError } from "../src/api";
import type { OpenTodoAPI } from "../src/api";

/** Minimal stand-in for the two POSTs the token creation uses. */
function fakeApi() {
  const state = {
    failure: null as Error | null,
    projectCalls: [] as string[],
    labelCalls: [] as string[],
    projectKeys: [] as Array<string | undefined>,
    labelKeys: [] as Array<string | undefined>,
  };
  return {
    state,
    createProject: async (name: string, key?: string) => {
      state.projectCalls.push(name);
      state.projectKeys.push(key);
      if (state.failure) throw state.failure;
      return { id: `prj-${name}`, name, parent_id: null, deleted_at: null };
    },
    createLabel: async (name: string, key?: string) => {
      state.labelCalls.push(name);
      state.labelKeys.push(key);
      if (state.failure) throw state.failure;
      return { id: `lbl-${name}`, name, deleted_at: null };
    },
  };
}

function makeEngine(api: ReturnType<typeof fakeApi>): SyncEngine {
  return new SyncEngine(api as unknown as OpenTodoAPI, { pollInterval: 30_000 });
}

describe("createTokenEntity", () => {
  it("# creates a project and puts it in the store", async () => {
    const api = fakeApi();
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "#", "Jardin")).toEqual({
      id: "prj-Jardin",
      name: "Jardin",
    });
    expect(api.state.projectCalls).toEqual(["Jardin"]);
    expect([...engine.projects.values()].map((p) => p.name)).toEqual(["Jardin"]);
    expect(engine.labels.size).toBe(0);
  });

  it("@ creates a label and puts it in the store", async () => {
    const api = fakeApi();
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "@", "urgent")).toEqual({
      id: "lbl-urgent",
      name: "urgent",
    });
    expect(api.state.labelCalls).toEqual(["urgent"]);
    expect([...engine.labels.values()].map((l) => l.name)).toEqual(["urgent"]);
    expect(engine.projects.size).toBe(0);
  });

  it("returns null and stores nothing when the server refuses", async () => {
    const api = fakeApi();
    api.state.failure = new ApiError(400, "OpenTodo API 400: name must not be blank");
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "#", "Jardin")).toBeNull();
    // The POST was really attempted: the failure is what kept the store empty.
    expect(api.state.projectCalls).toEqual(["Jardin"]);
    expect(engine.projects.size).toBe(0);
  });

  it("returns null and stores nothing when offline (no phantom entity)", async () => {
    const api = fakeApi();
    api.state.failure = new Error("net::ERR_INTERNET_DISCONNECTED");
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "@", "urgent")).toBeNull();
    expect(engine.labels.size).toBe(0);
  });

  it("sends an Idempotency-Key and replays it on a retry of the same name", async () => {
    const api = fakeApi();
    const engine = makeEngine(api);
    // The POST may have succeeded server-side even though the answer never
    // came back: the retry has to carry the very same key.
    api.state.failure = new Error("net::ERR_INTERNET_DISCONNECTED");

    expect(await createTokenEntity(engine, "#", "Jardin")).toBeNull();
    api.state.failure = null;
    expect(await createTokenEntity(engine, "#", "Jardin")).not.toBeNull();

    expect(api.state.projectKeys).toHaveLength(2);
    expect(api.state.projectKeys[0]).toBeTruthy();
    expect(api.state.projectKeys[1]).toBe(api.state.projectKeys[0]);
  });

  it("gives another case its own key (same key + other body would be a 409)", async () => {
    const api = fakeApi();
    const engine = makeEngine(api);
    api.state.failure = new Error("net::ERR_INTERNET_DISCONNECTED");

    expect(await createTokenEntity(engine, "#", "Jardin")).toBeNull();
    expect(await createTokenEntity(engine, "#", "jardin")).toBeNull();

    expect(api.state.projectKeys[1]).not.toBe(api.state.projectKeys[0]);
  });

  it("forgets the key once the entity exists (a later create is a new attempt)", async () => {
    const api = fakeApi();
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "@", "urgent")).not.toBeNull();
    expect(await createTokenEntity(engine, "@", "urgent")).not.toBeNull();

    expect(api.state.labelKeys).toHaveLength(2);
    expect(api.state.labelKeys[1]).not.toBe(api.state.labelKeys[0]);
  });

  it("keeps # and @ keys apart for the same name", async () => {
    const api = fakeApi();
    const engine = makeEngine(api);
    api.state.failure = new ApiError(500, "boom");

    expect(await createTokenEntity(engine, "#", "urgent")).toBeNull();
    expect(await createTokenEntity(engine, "@", "urgent")).toBeNull();

    expect(api.state.labelKeys[0]).not.toBe(api.state.projectKeys[0]);
  });
});
