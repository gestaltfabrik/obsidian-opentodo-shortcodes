import { describe, it, expect } from "vitest";
import {
  parseDueText,
  buildTaskPatch,
  descriptionTooLong,
  MAX_DESCRIPTION_BYTES,
  type TaskDraft,
} from "../src/taskeditor";
import { todayStr, addDays } from "../src/dates";
import { MockSyncEngine, makeTask } from "./helpers";

function engine(): MockSyncEngine {
  return new MockSyncEngine();
}

/** Draft mirroring a task's current values (nothing changed yet). */
function draftOf(task: ReturnType<typeof makeTask>): TaskDraft {
  return {
    title: task.title,
    dueText: task.due ? (task.due.time ? `${task.due.date} ${task.due.time}` : task.due.date) : "",
    priority: task.priority ?? 4,
    projectId: task.project_id ?? null,
    labels: task.labels ?? [],
    description: task.description ?? "",
  };
}

describe("parseDueText", () => {
  it("resolves a French keyword", () => {
    expect(parseDueText("demain", engine())).toEqual({ date: addDays(todayStr(), 1) });
  });

  it("resolves a keyword with a time (9h30 form)", () => {
    expect(parseDueText("demain 9h30", engine())).toEqual({
      date: addDays(todayStr(), 1),
      time: "09:30",
    });
  });

  it("resolves an absolute date and time", () => {
    expect(parseDueText("2027-01-15 14:00", engine())).toEqual({
      date: "2027-01-15",
      time: "14:00",
    });
  });

  it("resolves DD/MM/YYYY", () => {
    expect(parseDueText("15/01/2027", engine())).toEqual({ date: "2027-01-15" });
  });

  it("returns null for empty input", () => {
    expect(parseDueText("", engine())).toBeNull();
    expect(parseDueText("   ", engine())).toBeNull();
  });

  it("returns null for unrecognized text", () => {
    expect(parseDueText("un de ces jours", engine())).toBeNull();
  });
});

describe("buildTaskPatch", () => {
  it("returns an empty patch when nothing changed", () => {
    const task = makeTask({
      title: "Tâche",
      due: { date: "2027-01-15", time: "09:00" },
      priority: 2,
      project_id: "proj-a",
      labels: ["l1"],
      description: "note",
    });
    expect(buildTaskPatch(task, draftOf(task), engine())).toEqual({});
  });

  it("sends only the title when it changed", () => {
    const task = makeTask({ title: "Tâche" });
    const patch = buildTaskPatch(task, { ...draftOf(task), title: "  Tâche 2  " }, engine());
    expect(patch).toEqual({ title: "Tâche 2" });
  });

  it("ignores an emptied title", () => {
    const task = makeTask({ title: "Tâche" });
    expect(buildTaskPatch(task, { ...draftOf(task), title: "   " }, engine())).toEqual({});
  });

  it("clears the due date when the field is emptied", () => {
    const task = makeTask({ title: "Tâche", due: { date: "2027-01-15" } });
    expect(buildTaskPatch(task, { ...draftOf(task), dueText: "" }, engine())).toEqual({
      due: null,
    });
  });

  it("leaves the due date alone when the text is unrecognized", () => {
    const task = makeTask({ title: "Tâche", due: { date: "2027-01-15" } });
    expect(
      buildTaskPatch(task, { ...draftOf(task), dueText: "un de ces jours" }, engine()),
    ).toEqual({});
  });

  it("patches the due date including its time", () => {
    const task = makeTask({ title: "Tâche", due: { date: "2027-01-15" } });
    expect(
      buildTaskPatch(task, { ...draftOf(task), dueText: "2027-01-15 18:30" }, engine()),
    ).toEqual({ due: { date: "2027-01-15", time: "18:30" } });
  });

  it("patches priority, project and description", () => {
    const task = makeTask({ title: "Tâche" });
    const patch = buildTaskPatch(
      task,
      { ...draftOf(task), priority: 1, projectId: "proj-b", description: "détails" },
      engine(),
    );
    expect(patch).toEqual({ priority: 1, project_id: "proj-b", description: "détails" });
  });

  it("clears the project when set back to none", () => {
    const task = makeTask({ title: "Tâche", project_id: "proj-a" });
    expect(buildTaskPatch(task, { ...draftOf(task), projectId: null }, engine())).toEqual({
      project_id: null,
    });
  });

  it("patches labels added or removed", () => {
    const task = makeTask({ title: "Tâche", labels: ["l1"] });
    expect(buildTaskPatch(task, { ...draftOf(task), labels: ["l1", "l2"] }, engine())).toEqual({
      labels: ["l1", "l2"],
    });
    expect(buildTaskPatch(task, { ...draftOf(task), labels: [] }, engine())).toEqual({
      labels: [],
    });
  });

  it("ignores a label reorder (same set)", () => {
    const task = makeTask({ title: "Tâche", labels: ["l1", "l2"] });
    expect(buildTaskPatch(task, { ...draftOf(task), labels: ["l2", "l1"] }, engine())).toEqual({});
  });
});

// Conformité API 1.32 (28/12/2026) : l'API refuse une description de plus de 64 Ko.
describe("descriptionTooLong", () => {
  it("accepts exactly 64 KB and refuses one byte more", () => {
    expect(descriptionTooLong("a".repeat(MAX_DESCRIPTION_BYTES))).toBe(false);
    expect(descriptionTooLong("a".repeat(MAX_DESCRIPTION_BYTES + 1))).toBe(true);
  });

  it("counts UTF-8 bytes, not characters", () => {
    // 40 000 accented characters: fewer than 65 536 characters, more bytes.
    const text = "é".repeat(40000);
    expect(text.length).toBeLessThan(MAX_DESCRIPTION_BYTES);
    expect(descriptionTooLong(text)).toBe(true);
  });

  it("lets an empty description through", () => {
    expect(descriptionTooLong("")).toBe(false);
  });
});
