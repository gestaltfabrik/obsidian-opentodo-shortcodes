import { describe, it, expect } from "vitest";
import { SyncEngine } from "../src/sync";
import { createTokenEntity } from "../src/tokencreate";
import { ApiError } from "../src/api";
import type { OpenTodoAPI } from "../src/api";

/** Minimal stand-in for the two POSTs the token creation uses. */
function fakeApi() {
  const state = { failure: null as Error | null, projectCalls: [] as string[], labelCalls: [] as string[] };
  return {
    state,
    createProject: async (name: string) => {
      state.projectCalls.push(name);
      if (state.failure) throw state.failure;
      return { id: `prj-${name}`, name, parent_id: null, deleted_at: null };
    },
    createLabel: async (name: string) => {
      state.labelCalls.push(name);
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

    expect(await createTokenEntity(engine, "#", "Jardin")).toBe(true);
    expect(api.state.projectCalls).toEqual(["Jardin"]);
    expect([...engine.projects.values()].map((p) => p.name)).toEqual(["Jardin"]);
    expect(engine.labels.size).toBe(0);
  });

  it("@ creates a label and puts it in the store", async () => {
    const api = fakeApi();
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "@", "urgent")).toBe(true);
    expect(api.state.labelCalls).toEqual(["urgent"]);
    expect([...engine.labels.values()].map((l) => l.name)).toEqual(["urgent"]);
    expect(engine.projects.size).toBe(0);
  });

  it("returns false and stores nothing when the server refuses", async () => {
    const api = fakeApi();
    api.state.failure = new ApiError(400, "OpenTodo API 400: name must not be blank");
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "#", "Jardin")).toBe(false);
    // The POST was really attempted: the failure is what kept the store empty.
    expect(api.state.projectCalls).toEqual(["Jardin"]);
    expect(engine.projects.size).toBe(0);
  });

  it("returns false and stores nothing when offline (no phantom entity)", async () => {
    const api = fakeApi();
    api.state.failure = new Error("net::ERR_INTERNET_DISCONNECTED");
    const engine = makeEngine(api);

    expect(await createTokenEntity(engine, "@", "urgent")).toBe(false);
    expect(engine.labels.size).toBe(0);
  });
});
