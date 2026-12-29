import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { subtaskDefaults } from "../src/subtaskmodal";
import { parseQuickAdd, type QuickAddResult } from "../src/quickadd";
import { MockSyncEngine, makeTask, makeProject, makeLabel } from "./helpers";

/** A quick-add result where nothing was parsed: only the title is left. */
function plain(title: string): QuickAddResult {
  return { title, projectId: null, labels: [], priority: null, due: null, time: null };
}

describe("subtaskDefaults", () => {
  const parent = makeTask({
    title: "Parent",
    project_id: "proj-1",
    due: { date: "2026-12-27" },
  });

  it("inherits the parent's project and due date when the title says nothing", () => {
    expect(subtaskDefaults(plain("Sous-tache"), parent)).toEqual({
      projectId: "proj-1",
      due: { date: "2026-12-27" },
      labels: [],
      priority: null,
      ignoredProject: null,
    });
  });

  it("keeps the parent's project when the title names another one, and reports it", () => {
    // The server refuses a subtask outside its parent's project (400
    // invalid_input, "parent must be in the same project").
    const qa = { ...plain("Sous-tache"), projectId: "proj-2" };
    expect(subtaskDefaults(qa, parent)).toEqual({
      projectId: "proj-1",
      due: { date: "2026-12-27" },
      labels: [],
      priority: null,
      ignoredProject: "proj-2",
    });
  });

  it("reports nothing when the title names the parent's own project", () => {
    const qa = { ...plain("Sous-tache"), projectId: "proj-1" };
    expect(subtaskDefaults(qa, parent).ignoredProject).toBeNull();
    expect(subtaskDefaults(qa, parent).projectId).toBe("proj-1");
  });

  it("lets the typed title override the due date", () => {
    const qa = { ...plain("Sous-tache"), due: { date: "2026-12-31", time: "09:30" } };
    expect(subtaskDefaults(qa, parent).due).toEqual({ date: "2026-12-31", time: "09:30" });
  });

  it("passes the @labels typed in the title through", () => {
    const qa = { ...plain("Sous-tache"), labels: ["label-a", "label-b"] };
    expect(subtaskDefaults(qa, parent).labels).toEqual(["label-a", "label-b"]);
  });

  it("stays without a project when the parent has none", () => {
    const orphan = makeTask({ title: "Sans projet" });
    expect(subtaskDefaults(plain("Sous-tache"), orphan)).toEqual({
      projectId: null,
      due: null,
      labels: [],
      priority: null,
      ignoredProject: null,
    });
    // A project typed on a parent that has none cannot be honoured either.
    const typed = { ...plain("Sous-tache"), projectId: "proj-9" };
    expect(subtaskDefaults(typed, orphan)).toEqual({
      projectId: null,
      due: null,
      labels: [],
      priority: null,
      ignoredProject: "proj-9",
    });
  });
});

describe("subtaskDefaults after the real quick-add parser", () => {
  // Freeze "today" at Sunday 2026-12-27, 12:00 local: the parser resolves
  // "demain" itself.
  beforeAll(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 27, 12, 0, 0) });
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it("takes the date and the @label from the title, and keeps the parent's project", () => {
    const engine = new MockSyncEngine();
    const work = makeProject({ name: "Work" });
    const urgent = makeLabel({ name: "urgent" });
    engine.projects.set(work.id, work);
    engine.labels.set(urgent.id, urgent);
    const parent = makeTask({ title: "Parent", project_id: "proj-1", due: { date: "2026-12-20" } });

    const qa = parseQuickAdd("Rappeler le client @urgent #Work demain", engine);

    expect(qa.title).toBe("Rappeler le client");
    expect(subtaskDefaults(qa, parent)).toEqual({
      projectId: "proj-1",
      due: { date: "2026-12-28" },
      labels: [urgent.id],
      priority: null,
      ignoredProject: work.id,
    });
  });

  it("falls back to the parent's project and due date when the title has none", () => {
    const engine = new MockSyncEngine();
    const parent = makeTask({ title: "Parent", project_id: "proj-1", due: { date: "2026-12-20" } });

    const qa = parseQuickAdd("Rappeler le client", engine);

    expect(subtaskDefaults(qa, parent)).toEqual({
      projectId: "proj-1",
      due: { date: "2026-12-20" },
      labels: [],
      priority: null,
      ignoredProject: null,
    });
  });

  it("keeps the priority typed in the title (p1 a p4)", () => {
    // B56 : le placeholder annonce « p1 accepted », le parseur l'extrait, et
    // le plan le perdait avant d'arriver au POST.
    const engine = new MockSyncEngine();
    const parent = makeTask({ title: "Parent", project_id: "proj-1" });
    const qa = parseQuickAdd("Rappeler le client p1", engine);
    expect(qa.title).toBe("Rappeler le client");
    expect(subtaskDefaults(qa, parent).priority).toBe(1);
  });
});
