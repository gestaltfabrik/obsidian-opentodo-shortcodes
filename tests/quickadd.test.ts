import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { parseQuickAdd, buildQuickAddPatch, quickDuePatch } from "../src/quickadd";
import type { Task } from "../src/types";
import { MockSyncEngine, makeProject, makeLabel } from "./helpers";

// Freeze "today" at Saturday 2026-12-05, 12:00 local — fake timers mock
// both Date.now() and new Date(), which the source code uses.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 5, 12, 0, 0) });
});

afterAll(() => {
  vi.useRealTimers();
});

function setup() {
  const engine = new MockSyncEngine();
  const work = makeProject({ name: "Work" });
  const sideProject = makeProject({ name: "Side Project" });
  const urgent = makeLabel({ name: "urgent" });
  const lowEnergy = makeLabel({ name: "low-energy" });
  engine.projects.set(work.id, work);
  engine.projects.set(sideProject.id, sideProject);
  engine.labels.set(urgent.id, urgent);
  engine.labels.set(lowEnergy.id, lowEnergy);
  return { engine, work, sideProject, urgent, lowEnergy };
}

describe("parseQuickAdd", () => {
  const { engine, work, sideProject, urgent, lowEnergy } = setup();

  it("plain text becomes the title", () => {
    const r = parseQuickAdd("Call the client", engine);
    expect(r.title).toBe("Call the client");
    expect(r.projectId).toBeNull();
    expect(r.due).toBeNull();
    expect(r.labels).toEqual([]);
    expect(r.priority).toBeNull();
  });

  it("extracts a known project with #", () => {
    const r = parseQuickAdd("Call the client #Work", engine);
    expect(r.title).toBe("Call the client");
    expect(r.projectId).toBe(work.id);
  });

  it("extracts a project with spaces using #\"...\"", () => {
    const r = parseQuickAdd('Task #"Side Project"', engine);
    expect(r.title).toBe("Task");
    expect(r.projectId).toBe(sideProject.id);
  });

  it("keeps an unknown #project in the title", () => {
    const r = parseQuickAdd("Task #Nope", engine);
    expect(r.title).toBe("Task #Nope");
    expect(r.projectId).toBeNull();
  });

  it("a bare weekday is the next one after today, as in OpenTodo's quick add", () => {
    // Clock frozen on a Saturday: "saturday" is next week's, not today. The
    // filter reads the same word the other way round (due = saturday includes
    // today, see tests/evaluator.test.ts): the plugin mirrors both, as
    // OpenTodo itself does.
    expect(parseQuickAdd("Task saturday", engine).due).toEqual({ date: "2026-12-12" });
    expect(parseQuickAdd("Task samedi", engine).due).toEqual({ date: "2026-12-12" });
  });

  it("extracts a known label with @", () => {
    const r = parseQuickAdd("Task @urgent", engine);
    expect(r.title).toBe("Task");
    expect(r.labels).toEqual([urgent.id]);
  });

  it("extracts a label with spaces using @\"...\"", () => {
    const r = parseQuickAdd('Task @"low-energy"', engine);
    expect(r.title).toBe("Task");
    expect(r.labels).toEqual([lowEnergy.id]);
  });

  it("attaches a label once even when it is typed twice", () => {
    const r = parseQuickAdd("Task @urgent @urgent", engine);
    expect(r.title).toBe("Task");
    expect(r.labels).toEqual([urgent.id]);
    // Bare and quoted forms of the same name dedupe too.
    expect(parseQuickAdd('Task @urgent @"urgent"', engine).labels).toEqual([urgent.id]);
    // Two different labels both survive, in the order they were typed.
    expect(parseQuickAdd("Task @low-energy @urgent", engine).labels).toEqual([
      lowEnergy.id,
      urgent.id,
    ]);
  });

  it("keeps an unknown @label in the title", () => {
    const r = parseQuickAdd("Task @unknown", engine);
    expect(r.title).toBe("Task @unknown");
    expect(r.labels).toEqual([]);
  });

  it("extracts p1–p4 priorities", () => {
    for (const p of [1, 2, 3, 4]) {
      const r = parseQuickAdd(`Task p${p}`, engine);
      expect(r.priority).toBe(p);
      expect(r.title).toBe("Task");
    }
  });

  it("extracts English date keywords", () => {
    expect(parseQuickAdd("Task today", engine).due).toEqual({ date: "2026-12-05" });
    expect(parseQuickAdd("Task tomorrow", engine).due).toEqual({ date: "2026-12-06" });
    expect(parseQuickAdd("Task friday", engine).due).toEqual({ date: "2026-12-11" });
    expect(parseQuickAdd("Task monday", engine).due).toEqual({ date: "2026-12-07" });
  });

  it("extracts French date keywords", () => {
    expect(parseQuickAdd("Task aujourd'hui", engine).due).toEqual({ date: "2026-12-05" });
    expect(parseQuickAdd("Task demain", engine).due).toEqual({ date: "2026-12-06" });
    expect(parseQuickAdd("Task après-demain", engine).due).toEqual({ date: "2026-12-07" });
    expect(parseQuickAdd("Task vendredi", engine).due).toEqual({ date: "2026-12-11" });
    expect(parseQuickAdd("Task lundi", engine).due).toEqual({ date: "2026-12-07" });
  });

  it("parses the apostrophe in aujourd'hui", () => {
    // 'aujourd'hui' contains a quote character — the tokenizer must not
    // treat it as a string delimiter
    const r = parseQuickAdd("Rappel aujourd'hui", engine);
    expect(r.due).toEqual({ date: "2026-12-05" });
    expect(r.title).toBe("Rappel");
  });

  it("extracts absolute dates", () => {
    expect(parseQuickAdd("Task 2026-12-24", engine).due).toEqual({ date: "2026-12-24" });
    expect(parseQuickAdd("Task 24/12/2026", engine).due).toEqual({ date: "2026-12-24" });
  });

  it("extracts multiple tokens at once (README example)", () => {
    const r = parseQuickAdd("Call the client #Work @urgent p2 tomorrow", engine);
    expect(r.title).toBe("Call the client");
    expect(r.projectId).toBe(work.id);
    expect(r.labels).toEqual([urgent.id]);
    expect(r.priority).toBe(2);
    expect(r.due).toEqual({ date: "2026-12-06" });
  });

  it("handles quoted words in the title (quotes preserved)", () => {
    // Bare quotes are not consumed — only #\"…\" and @\"…\" are. Quotes
    // typed in a title are kept as-is.
    const r = parseQuickAdd('Say "hello world" tomorrow', engine);
    expect(r.title).toBe('Say "hello world"');
    expect(r.due).toEqual({ date: "2026-12-06" });
  });

  // ─── French date phrases (#11) ───

  it("ce soir → today", () => {
    const r = parseQuickAdd("Appeler maman ce soir", engine);
    expect(r.due).toEqual({ date: "2026-12-05" });
    expect(r.title).toBe("Appeler maman");
  });

  it("dans N jours → future offset", () => {
    expect(parseQuickAdd("Rapport dans 3 jours", engine).due).toEqual({
      date: "2026-12-08",
    });
    expect(parseQuickAdd("Rapport dans 10 jours", engine).due).toEqual({
      date: "2026-12-15",
    });
  });

  it("il y a N jours → past offset", () => {
    expect(parseQuickAdd("Revue il y a 2 jours", engine).due).toEqual({
      date: "2026-12-03",
    });
  });

  it("in N days / N days ago (English phrases)", () => {
    expect(parseQuickAdd("Report in 3 days", engine).due).toEqual({
      date: "2026-12-08",
    });
    expect(parseQuickAdd("Review 2 days ago", engine).due).toEqual({
      date: "2026-12-03",
    });
  });

  it("day after tomorrow (multi-word English keyword)", () => {
    // Documented in the README — must resolve, not stay in the title
    const r = parseQuickAdd("Report day after tomorrow", engine);
    expect(r.due).toEqual({ date: "2026-12-07" });
    expect(r.title).toBe("Report");
  });

  it("hier is now recognized (was not before)", () => {
    expect(parseQuickAdd("Tâche hier", engine).due).toEqual({ date: "2026-12-04" });
  });

  it("first date wins, second stays in title", () => {
    const r = parseQuickAdd("Tâche demain ce soir", engine);
    expect(r.due).toEqual({ date: "2026-12-06" });
    expect(r.title).toBe("Tâche ce soir");
  });

  it("a prototype name in a title is a word, not a date", () => {
    // `lower in DAY_WORDS` (then `SIMPLE_DATE_KEYWORDS`) was true for
    // "constructor" and "__proto__": an empty object as the due date, or an
    // exception out of parseQuickAdd.
    const ctor = parseQuickAdd("Task constructor", engine);
    expect(ctor.due).toBeNull();
    expect(ctor.title).toBe("Task constructor");
    const proto = parseQuickAdd("Task __proto__", engine);
    expect(proto.due).toBeNull();
    expect(proto.title).toBe("Task __proto__");
  });

  it("a date that does not exist stays in the title", () => {
    const dmy = parseQuickAdd("Tache 31/02/2026", engine);
    expect(dmy.due).toBeNull();
    expect(dmy.title).toBe("Tache 31/02/2026");
    const iso = parseQuickAdd("Tache 2026-02-31", engine);
    expect(iso.due).toBeNull();
    expect(iso.title).toBe("Tache 2026-02-31");
    // A real leap day is still a date.
    expect(parseQuickAdd("Tache 29/02/2024", engine).due).toEqual({ date: "2024-02-29" });
  });

  it("a second absolute date stays in the title too", () => {
    // The DD/MM/YYYY and YYYY-MM-DD branches used to consume the token
    // without putting it back, so the second date disappeared.
    const dmy = parseQuickAdd("Tâche 01/02/2026 05/03/2026", engine);
    expect(dmy.due).toEqual({ date: "2026-02-01" });
    expect(dmy.title).toBe("Tâche 05/03/2026");

    const iso = parseQuickAdd("Tâche 2026-02-01 2026-03-05", engine);
    expect(iso.due).toEqual({ date: "2026-02-01" });
    expect(iso.title).toBe("Tâche 2026-03-05");
  });

  it("weekday tokens that look like titles stay when unknown", () => {
    // 'mardi' is known; a made-up word is not
    const r = parseQuickAdd("Flurbnarf", engine);
    expect(r.title).toBe("Flurbnarf");
    expect(r.due).toBeNull();
  });

  it("is case-insensitive on project names", () => {
    const r = parseQuickAdd("Task #work", engine);
    expect(r.projectId).toBe(work.id);
  });

  // ─── Time in quick-add ───

  it("extracts HH:MM time (14:00)", () => {
    const r = parseQuickAdd("Réunion demain 14:00", engine);
    expect(r.due).toEqual({ date: "2026-12-06", time: "14:00" });
    expect(r.title).toBe("Réunion");
  });

  it("extracts French time format (15h30, 9h)", () => {
    expect(parseQuickAdd("Task demain 15h30", engine).due).toEqual({ date: "2026-12-06", time: "15:30" });
    expect(parseQuickAdd("Task today 9h", engine).due).toEqual({ date: "2026-12-05", time: "09:00" });
    expect(parseQuickAdd("Task today 9h", engine).title).toBe("Task");
  });

  it("a time with no date lands on today, or tomorrow when it has passed", () => {
    // Clock frozen at 12:00: 14:00 is still ahead, so today.
    const later = parseQuickAdd("Task 14:00", engine);
    expect(later.due).toEqual({ date: "2026-12-05", time: "14:00" });
    expect(later.time).toBe("14:00");
    expect(later.title).toBe("Task");
    // 09:00 has already passed: tomorrow, like OpenTodo's own quick add.
    expect(parseQuickAdd("Task 9h", engine).due).toEqual({ date: "2026-12-06", time: "09:00" });
    // The current minute counts as passed.
    expect(parseQuickAdd("Task 12:00", engine).due).toEqual({ date: "2026-12-06", time: "12:00" });
    // A date typed alongside still wins over the today/tomorrow rule.
    expect(parseQuickAdd("Task demain 9h", engine).due).toEqual({ date: "2026-12-06", time: "09:00" });
  });

  it("a second time stays in the title", () => {
    // Two times used to cancel out: the first was overwritten and neither
    // was put back into the title.
    const r = parseQuickAdd("Task demain 9h 18h", engine);
    expect(r.due).toEqual({ date: "2026-12-06", time: "09:00" });
    expect(r.title).toBe("Task 18h");
  });

  it("invalid times stay in the title", () => {
    expect(parseQuickAdd("Task 25:00", engine).title).toBe("Task 25:00");
    expect(parseQuickAdd("Task 14:75", engine).title).toBe("Task 14:75");
    // 300 is not a valid time token (3 digits before separator)
    expect(parseQuickAdd("Task 300:00", engine).title).toBe("Task 300:00");
    // Bare number without separator or 'h' is not a time
    expect(parseQuickAdd("Task 9", engine).title).toBe("Task 9");
  });

  it("time works with absolute dates too", () => {
    const r = parseQuickAdd("Task 24/12/2026 18:30", engine);
    expect(r.due).toEqual({ date: "2026-12-24", time: "18:30" });
    expect(r.title).toBe("Task");
  });
});

describe("buildQuickAddPatch", () => {
  const { engine, work, urgent } = setup();

  const baseTask = (over: Partial<Task> = {}): Task => ({
    id: "t1",
    title: "Plain title",
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: 1,
    ...over,
  });

  const patchOf = (task: Task, text: string) =>
    buildQuickAddPatch(task, parseQuickAdd(text, engine));

  it("returns nothing when the text changes nothing", () => {
    expect(patchOf(baseTask(), "Plain title")).toEqual({});
    expect(patchOf(baseTask({ title: "Rien" }), "Rien")).toEqual({});
  });

  it("attaches the label and the project of a title that already carries the tokens", () => {
    // The reported case: the title is literally "#Work @urgent", the names
    // exist, accepting them in the popup does not change the text.
    const patch = patchOf(baseTask({ title: "Call #Work @urgent" }), "Call #Work @urgent");
    expect(patch.title).toBe("Call");
    expect(patch.project_id).toBe(work.id);
    expect(patch.labels).toEqual([urgent.id]);
  });

  it("does not resend a label the task already has", () => {
    const task = baseTask({ title: "Call", labels: [urgent.id] });
    expect(patchOf(task, "Call @urgent")).toEqual({});
  });

  it("does not resend the project the task already has", () => {
    const task = baseTask({ title: "Call", project_id: work.id });
    expect(patchOf(task, "Call #Work")).toEqual({});
  });

  it("never clears a field the text says nothing about", () => {
    const task = baseTask({ title: "Call", project_id: work.id, labels: [urgent.id], due: { date: "2026-12-05" } });
    expect(patchOf(task, "Call later")).toEqual({ title: "Call later" });
  });

  it("ignores an emptied title (only tokens typed)", () => {
    const patch = patchOf(baseTask({ title: "Call" }), "#Work @urgent");
    expect(patch.title).toBeUndefined();
    expect(patch.project_id).toBe(work.id);
    expect(patch.labels).toEqual([urgent.id]);
  });

  it("carries due date and priority when they change", () => {
    const patch = patchOf(baseTask(), "Call p1 tomorrow");
    expect(patch.title).toBe("Call");
    expect(patch.priority).toBe(1);
    expect(patch.due).toEqual({ date: "2026-12-06" });
  });

  it("does not resend an identical due date or priority", () => {
    const task = baseTask({ title: "Call", priority: 1, due: { date: "2026-12-06" } });
    expect(patchOf(task, "Call p1 tomorrow")).toEqual({});
  });

  it("never removes a label the text does not mention", () => {
    // The title carries "@urgent" (token left by an older version) and the
    // task also has another label: saving must not drop it.
    const task = baseTask({
      title: "Call @urgent",
      labels: ["label-urgent", "label-low-energy"],
    });
    const patch = patchOf(task, "Call @urgent");
    // The token is stripped from the title, but no label is sent: the task
    // keeps both.
    expect(patch.title).toBe("Call");
    expect(patch.labels).toBeUndefined();
  });

  it("keeps the time already set when the text only names the day", () => {
    const task = baseTask({
      title: "Call",
      due: { date: "2026-12-05", time: "09:30" },
    });
    // The title text itself names the day (task created elsewhere, or the
    // date typed in the title): the due date is unchanged, so is the time.
    expect(patchOf(task, "Call today")).toEqual({});
  });
});

describe("quickDuePatch (menu des echeances rapides)", () => {
  const baseTask = (over: Partial<Task> = {}): Task => ({
    id: "t1",
    title: "Call",
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: 1,
    ...over,
  });

  it("ecrit la date demandee quand elle change", () => {
    expect(quickDuePatch(baseTask(), "2026-12-06")).toEqual({ due: { date: "2026-12-06" } });
    expect(quickDuePatch(baseTask({ due: { date: "2026-12-05" } }), "2026-12-06")).toEqual({
      due: { date: "2026-12-06" },
    });
  });

  it("ne touche a rien quand la tache tombe deja ce jour-la (B100)", () => {
    // « Aujourd'hui » sur une tache due aujourd'hui a 9h30 : la date ne bouge
    // pas, l'heure ne doit pas disparaitre pour autant.
    const task = baseTask({ due: { date: "2026-12-05", time: "09:30" } });
    expect(quickDuePatch(task, "2026-12-05")).toBeNull();
    // Sans heure non plus : rien a ecrire, aucune requete inutile.
    expect(quickDuePatch(baseTask({ due: { date: "2026-12-05" } }), "2026-12-05")).toBeNull();
  });
});
