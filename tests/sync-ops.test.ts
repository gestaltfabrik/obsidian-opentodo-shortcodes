import { describe, it, expect } from "vitest";
import { SyncEngine } from "../src/sync";
import type { OpenTodoAPI } from "../src/api";
import type { SyncOp } from "../src/types";

/**
 * Ops that name an entity this device has never seen (a task created on
 * another device while the plugin was not running). The engine has to build
 * a usable row from them: a shell with `undefined` fields made the `search:`
 * filter throw and took the whole block down (B4, 22/12/2026).
 */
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

function op(field: string, value: unknown): SyncOp {
  return { id: `op-${field}`, entity: "task", entityId: "t1", field, value, ts: 1, device: "phone" };
}

describe("sync ops on an unknown entity", () => {
  it("creates a task with the defaults filled in", async () => {
    const engine = new SyncEngine(apiWithOps([op("title", "Milk")]), { pollInterval: 100000 });
    await engine.refresh();
    const task = engine.tasks.get("t1");
    expect(task).toBeDefined();
    expect(task!.title).toBe("Milk");
    expect(task!.project_id).toBeNull();
    expect(task!.priority).toBe(4);
    expect(task!.due).toBeNull();
    expect(task!.labels).toEqual([]);
    expect(task!.completed_at).toBeNull();
    expect(task!.deleted_at).toBeNull();
    expect(task!.created_at).toBe(0);
  });

  it("keeps a field the ops never sent usable (no undefined left)", async () => {
    const engine = new SyncEngine(apiWithOps([op("position", 3)]), { pollInterval: 100000 });
    await engine.refresh();
    const task = engine.tasks.get("t1");
    expect(task!.title).toBe("");
    expect(task!.due).toBeNull();
    expect(task!.labels).toEqual([]);
  });

  it("lets the later ops overwrite the defaults", async () => {
    const engine = new SyncEngine(
      apiWithOps([op("position", 3), op("title", "Milk"), op("priority", 1)]),
      { pollInterval: 100000 },
    );
    await engine.refresh();
    const task = engine.tasks.get("t1");
    expect(task!.title).toBe("Milk");
    expect(task!.priority).toBe(1);
    expect(task!.position).toBe(3);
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
