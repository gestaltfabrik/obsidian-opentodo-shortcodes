import { describe, it, expect } from "vitest";
import {
  blankTask,
  blankProject,
  blankLabel,
  blankSection,
  patchEntity,
  normalizeTask,
  normalizeProject,
  normalizeLabel,
  normalizeSection,
} from "../src/entities";
import type { Task } from "../src/types";

describe("blank entity defaults", () => {
  it("a blank task carries every required field with a usable default", () => {
    const task = blankTask("t1");
    expect(task).toEqual({
      id: "t1",
      title: "",
      project_id: null,
      priority: 4,
      due: null,
      labels: [],
      completed_at: null,
      deleted_at: null,
      created_at: 0,
    });
  });

  it("blanks projects, labels and sections the same way", () => {
    expect(blankProject("p1")).toEqual({ id: "p1", name: "", parent_id: null, deleted_at: null });
    expect(blankLabel("l1")).toEqual({ id: "l1", name: "", deleted_at: null });
    expect(blankSection("s1")).toEqual({
      id: "s1",
      name: "",
      project_id: "",
      deleted_at: null,
    });
  });
});

describe("patchEntity", () => {
  it("folds the patch in place: the store hands out references to its objects", () => {
    const task = blankTask("t1");
    const same = patchEntity(task, { title: "Call the client", priority: 1 });
    expect(same).toBe(task);
    expect(task.title).toBe("Call the client");
    expect(task.priority).toBe(1);
    // Untouched fields stay as they were.
    expect(task.labels).toEqual([]);
  });

  it("ignores undefined, which is not a value the patch carries", () => {
    const task = blankTask("t1");
    // An object literal built from optional properties has a key for each of
    // them, undefined or not: that must not wipe the default.
    patchEntity(task, { title: undefined, priority: undefined, due: undefined });
    expect(task.title).toBe("");
    expect(task.priority).toBe(4);
    expect(task.due).toBeNull();
  });

  it("writes null, which is a real value (detaching a parent, clearing a date)", () => {
    const task = blankTask("t1");
    patchEntity(task, { parent_id: "p" });
    expect(task.parent_id).toBe("p");
    patchEntity(task, { parent_id: null });
    expect(task.parent_id).toBeNull();
  });
});

describe("normalize*", () => {
  it("completes a task answer that misses required fields", () => {
    // What an older server, a partial REST answer or an old cache can send.
    const raw = { id: "t1", title: "Buy milk" } as Partial<Task> & { id: string };
    const task = normalizeTask(raw);
    expect(task.title).toBe("Buy milk");
    expect(task.project_id).toBeNull();
    expect(task.priority).toBe(4);
    expect(task.due).toBeNull();
    expect(task.labels).toEqual([]);
    expect(task.completed_at).toBeNull();
    expect(task.deleted_at).toBeNull();
    expect(task.created_at).toBe(0);
  });

  it("keeps every field the answer does carry, known or not", () => {
    const raw = {
      id: "t1",
      title: "Buy milk",
      priority: 1,
      due: { date: "2026-12-31", time: "09:30" },
      labels: ["l1"],
      completed_at: 1700000000000,
      // A field the plugin does not model yet: dropping it would lose what
      // the next write sends back.
      fields: { cf_1: "x" },
      something_new: 42,
    } as Partial<Task> & { id: string };
    const task = normalizeTask(raw) as Task & { something_new?: number };
    expect(task.priority).toBe(1);
    expect(task.due).toEqual({ date: "2026-12-31", time: "09:30" });
    expect(task.labels).toEqual(["l1"]);
    expect(task.completed_at).toBe(1700000000000);
    expect(task.fields).toEqual({ cf_1: "x" });
    expect(task.something_new).toBe(42);
  });

  it("does not mutate the object it is given", () => {
    const raw = { id: "t1", title: "Buy milk" } as Partial<Task> & { id: string };
    const task = normalizeTask(raw);
    expect(task).not.toBe(raw);
    expect(raw).toEqual({ id: "t1", title: "Buy milk" });
  });

  it("is idempotent: normalising twice gives the same task", () => {
    const once = normalizeTask({ id: "t1", title: "x", priority: 2 });
    expect(normalizeTask(once)).toEqual(once);
  });

  it("completes projects, labels and sections", () => {
    expect(normalizeProject({ id: "p1", name: "Work" })).toEqual({
      id: "p1",
      name: "Work",
      parent_id: null,
      deleted_at: null,
    });
    expect(normalizeLabel({ id: "l1" })).toEqual({
      id: "l1",
      name: "",
      deleted_at: null,
    });
    expect(normalizeSection({ id: "s1", name: "Today", project_id: "p1" })).toEqual({
      id: "s1",
      name: "Today",
      project_id: "p1",
      deleted_at: null,
    });
  });
});
