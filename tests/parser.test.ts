import { describe, it, expect } from "vitest";
import { parseFilter } from "../src/filter/parser";

describe("parseFilter", () => {
  // ─── Simple atoms ───

  it("parses a project filter", () => {
    expect(parseFilter("#Work")).toEqual({
      type: "project",
      name: "Work",
      recursive: false,
    });
  });

  it("parses a recursive project filter", () => {
    expect(parseFilter("##Work")).toEqual({
      type: "project",
      name: "Work",
      recursive: true,
    });
  });

  it("parses a label filter", () => {
    expect(parseFilter("@urgent")).toEqual({ type: "label", name: "urgent" });
  });

  it("parses priorities p1–p4", () => {
    expect(parseFilter("p1")).toEqual({ type: "priority", value: 1 });
    expect(parseFilter("p4")).toEqual({ type: "priority", value: 4 });
  });

  it("parses two-word keywords", () => {
    expect(parseFilter("no date")).toEqual({ type: "noField", field: "date" });
    expect(parseFilter("no project")).toEqual({ type: "noField", field: "project" });
    expect(parseFilter("no labels")).toEqual({ type: "noField", field: "labels" });
  });

  // ─── Field spellings of the bare keywords ───

  it("parses `due = no date` as the bare `no date` keyword", () => {
    // What people type; the block builder emits the bare keyword.
    expect(parseFilter("due = no date")).toEqual({ type: "noField", field: "date" });
    expect(parseFilter("due = sans date")).toEqual({ type: "noField", field: "date" });
    expect(parseFilter("due = no time")).toEqual({ type: "noField", field: "time" });
    expect(parseFilter("deadline = no deadline")).toEqual({
      type: "noField",
      field: "deadline",
    });
    expect(parseFilter("start = no start")).toEqual({ type: "noField", field: "start" });
  });

  it("parses `start = someday` as the bare `someday` keyword", () => {
    // `someday` is the one value of `start` no date can spell: it used to
    // fail parsing and take the whole block down.
    expect(parseFilter("start = someday")).toEqual({ type: "keyword", name: "someday" });
    expect(parseFilter("start = un jour")).toEqual({ type: "keyword", name: "someday" });
    expect(parseFilter("start = un de ces jours")).toEqual({ type: "keyword", name: "someday" });
    // Still a real date value for the other spellings.
    expect(parseFilter("start = today")).toEqual({
      type: "comparison",
      field: "start",
      op: "=",
      value: { kind: "relative", name: "today" },
    });
  });

  it("still reads a real date value after the field", () => {
    expect(parseFilter("due = today")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "today" },
    });
  });

  it("rejects an absence that names another field", () => {
    // `due = no deadline` says nothing about a due date.
    expect(() => parseFilter("due = no deadline")).toThrow();
    // No absence to name for these two: a task always has them once it exists.
    expect(() => parseFilter("created = no date")).toThrow();
    expect(() => parseFilter("completed = no date")).toThrow();
  });

  it("refuses a date the calendar does not have", () => {
    expect(() => parseFilter("due = 31/02/2026")).toThrow(/date/i);
    expect(() => parseFilter("due = 2026-02-31")).toThrow(/date/i);
    expect(() => parseFilter("due = 2026-04-31")).toThrow(/date/i);
    // A real day still parses, in both spellings (29 February is a leap day).
    expect(parseFilter("due = 29/02/2024")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "absolute", date: "2024-02-29" },
    });
    expect(parseFilter("due = 2024-02-29")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "absolute", date: "2024-02-29" },
    });
  });

  it("reads a doubled equals as one", () => {
    // `due == today` used to leave "= today" to the value reader, which
    // answered "Expected a date value at position 6".
    expect(parseFilter("due == today")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "today" },
    });
  });

  it("names priority when it is compared with something else than =", () => {
    // Used to fall through to "Unknown term at position 1" for a filter that
    // exists; the four levels are named, there is no scale to compare.
    expect(() => parseFilter("priority > p2")).toThrow(/priority/i);
    expect(() => parseFilter("priority < p2")).toThrow(/priority/i);
    expect(() => parseFilter("priority >= p2")).toThrow(/priority/i);
  });

  it("reads assignee as a field too", () => {
    expect(parseFilter("assignee = bob")).toEqual({ type: "assignee", value: "bob" });
    expect(parseFilter("assignee = none")).toEqual({ type: "assignee", value: "none" });
    expect(parseFilter("assignee = any")).toEqual({ type: "assignee", value: "any" });
    expect(parseFilter("assigné = Alice")).toEqual({ type: "assignee", value: "alice" });
    // The colon form is untouched.
    expect(parseFilter("assignee:bob")).toEqual({ type: "assignee", value: "bob" });
  });

  it("parses `priority = p2` as the bare `p2` keyword", () => {
    expect(parseFilter("priority = p2")).toEqual({ type: "priority", value: 2 });
    expect(parseFilter("priority = 2")).toEqual({ type: "priority", value: 2 });
    expect(parseFilter("priority=p1")).toEqual({ type: "priority", value: 1 });
  });

  it("rejects a priority value outside p1-p4, and an operator other than =", () => {
    expect(() => parseFilter("priority = p5")).toThrow();
    expect(() => parseFilter("priority = 7")).toThrow();
    expect(() => parseFilter("priority")).toThrow();
  });

  it("keeps `due = no date` inside a larger filter", () => {
    const expected = {
      type: "and" as const,
      left: { type: "noField" as const, field: "date" },
      right: { type: "priority" as const, value: 2 },
    };
    expect(parseFilter("due = no date & p2")).toEqual(expected);
    // One condition per line, the way a block is written.
    expect(parseFilter("due = no date\np2")).toEqual(expected);
  });

  it("parses single-word keywords", () => {
    expect(parseFilter("overdue")).toEqual({ type: "keyword", name: "overdue" });
    expect(parseFilter("today")).toEqual({ type: "keyword", name: "today" });
    expect(parseFilter("completed")).toEqual({ type: "keyword", name: "completed" });
  });

  it("parses quoted project and label names", () => {
    expect(parseFilter('#"My Project"')).toEqual({
      type: "project",
      name: "My Project",
      recursive: false,
    });
    expect(parseFilter('@"Very Urgent"')).toEqual({
      type: "label",
      name: "Very Urgent",
    });
  });

  it("parses escapes inside quoted names", () => {
    expect(parseFilter('#"Say \\"Hi\\""')).toEqual({
      type: "project",
      name: 'Say "Hi"',
      recursive: false,
    });
  });

  // ─── Comparison operators ───

  it("parses date comparisons with symbols", () => {
    expect(parseFilter("due = today")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "today" },
    });
    expect(parseFilter("due < tomorrow")).toEqual({
      type: "comparison",
      field: "due",
      op: "<",
      value: { kind: "relative", name: "tomorrow" },
    });
    expect(parseFilter("due >= friday")).toEqual({
      type: "comparison",
      field: "due",
      op: ">=",
      value: { kind: "relative", name: "friday" },
    });
  });

  it("parses date comparisons with words", () => {
    expect(parseFilter("deadline before friday")).toEqual({
      type: "comparison",
      field: "deadline",
      op: "before",
      value: { kind: "relative", name: "friday" },
    });
    expect(parseFilter("created after yesterday")).toEqual({
      type: "comparison",
      field: "created",
      op: "after",
      value: { kind: "relative", name: "yesterday" },
    });
  });

  it("parses all comparable fields", () => {
    for (const field of ["due", "created", "deadline", "start", "completed"]) {
      const node = parseFilter(`${field} = today`);
      expect(node).toEqual({
        type: "comparison",
        field,
        op: "=",
        value: { kind: "relative", name: "today" },
      });
    }
  });

  // ─── Date values ───

  it("parses absolute dates", () => {
    expect(parseFilter("due = 2026-12-05")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "absolute", date: "2026-12-05" },
    });
    expect(parseFilter("due = 05/12/2026")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "absolute", date: "2026-12-05" },
    });
  });

  it("parses offsets", () => {
    expect(parseFilter("due = 3 days")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "offset", days: 3, direction: "future" },
    });
    expect(parseFilter("due = 7 days ago")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "offset", days: 7, direction: "past" },
    });
  });

  it("parses periods", () => {
    expect(parseFilter("due = this week")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "period", prefix: "this", unit: "week" },
    });
    expect(parseFilter("due = last month")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "period", prefix: "last", unit: "month" },
    });
    expect(parseFilter("due = next quarter")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "period", prefix: "next", unit: "quarter" },
    });
  });

  it("parses ISO weeks and months as periods", () => {
    expect(parseFilter("due = 2026-W49")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "week", year: 2026, week: 49 },
    });
    expect(parseFilter("due = 2026-12")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "month", year: 2026, month: 12 },
    });
    // 2026 is a long year (53 ISO weeks), 2025 is not.
    expect(parseFilter("due = 2026-W53")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "week", year: 2026, week: 53 },
    });
  });

  it("refuse un mois ou une semaine qui n'existent pas (B93)", () => {
    // Acceptes puis resolus a null, ces filtres ne matchaient rien en
    // silence : le bloc disait « Aucune tache ne correspond » au lieu de
    // montrer une erreur de filtre, contrairement a une date impossible.
    for (const code of ["2025-W53", "2026-W00", "2026-W54", "2026-13", "2026-00"]) {
      expect(() => parseFilter(`due = ${code}`), code).toThrow(/date/i);
      expect(() => parseFilter(`due >= ${code}`), code).toThrow(/date/i);
    }
  });

  it("refuse aussi une periode de sector: qui n'existe pas (B98)", () => {
    // Meme trou que B93, reste ouvert sur `sector:` : la periode etait relue
    // telle quelle et ne comparait qu'une chaine, donc le filtre ne matchait
    // rien en silence. Un trimestre, lui, existe toujours.
    for (const code of ["2025-W53", "2026-W00", "2026-W54", "2026-13", "2026-00"]) {
      expect(() => parseFilter(`sector: ${code}`), code).toThrow(/sector|secteur/i);
    }
    expect(parseFilter("sector: 2026-W53")).toEqual({
      type: "sector",
      value: { kind: "raw", period: "2026-W53" },
    });
    expect(parseFilter("sector: 2026-12")).toEqual({
      type: "sector",
      value: { kind: "raw", period: "2026-12" },
    });
  });

  // ─── Search / section / energy ───

  it("parses search filters", () => {
    expect(parseFilter("search:invoice")).toEqual({
      type: "search",
      field: "both",
      text: "invoice",
    });
    expect(parseFilter("notes:reminder")).toEqual({
      type: "search",
      field: "notes",
      text: "reminder",
    });
  });

  it("parses section filters", () => {
    expect(parseFilter("section:In Progress")).toEqual({
      type: "section",
      name: "In Progress",
    });
  });

  it("parses energy filters", () => {
    for (const level of ["deep", "medium", "low"]) {
      expect(parseFilter(`energy:${level}`)).toEqual({
        type: "energy",
        value: level,
      });
    }
  });

  it("rejects invalid energy values", () => {
    expect(() => parseFilter("energy:hyperfocus")).toThrow();
  });

  // ─── Logical operators ───

  it("parses AND with &", () => {
    const node = parseFilter("#Work & p1");
    expect(node).toEqual({
      type: "and",
      left: { type: "project", name: "Work", recursive: false },
      right: { type: "priority", value: 1 },
    });
  });

  it("parses OR with |", () => {
    const node = parseFilter("overdue | due = today");
    expect(node).toEqual({
      type: "or",
      left: { type: "keyword", name: "overdue" },
      right: {
        type: "comparison",
        field: "due",
        op: "=",
        value: { kind: "relative", name: "today" },
      },
    });
  });

  it("parses NOT with !", () => {
    expect(parseFilter("!completed")).toEqual({
      type: "not",
      child: { type: "keyword", name: "completed" },
    });
  });

  it("parses grouping with parentheses", () => {
    const node = parseFilter("(overdue | today) & #Work");
    expect(node.type).toBe("and");
    expect(node.type === "and" && node.left.type).toBe("or");
  });

  it("gives & higher precedence than |", () => {
    // a | b & c  should parse as  a | (b & c), not (a | b) & c
    const node = parseFilter("overdue | #Work & p1");
    expect(node.type).toBe("or");
    expect(node.type === "or" && node.right.type).toBe("and");
  });

  it("parses nested groups", () => {
    const node = parseFilter("!(overdue & today)");
    expect(node.type).toBe("not");
    expect(node.type === "not" && node.child.type).toBe("and");
  });

  it("is case-insensitive on keywords and operators", () => {
    expect(parseFilter("Overdue")).toEqual({ type: "keyword", name: "overdue" });
    expect(parseFilter("TODAY")).toEqual({ type: "keyword", name: "today" });
    expect(parseFilter("DUE = Today")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "today" },
    });
  });

  it("does not treat a keyword as prefix of a longer word", () => {
    // "today" should not match inside "todayish" (matchWord checks boundaries)
    expect(() => parseFilter("todayish")).toThrow();
  });

  it("an empty filter is the `all` node", () => {
    // A block that only carries options (`sort: due`, `noinput`…) or the
    // empty code the block builder generates when no condition is picked.
    expect(parseFilter("")).toEqual({ type: "all" });
    expect(parseFilter("   ")).toEqual({ type: "all" });
    expect(parseFilter("\n\t ")).toEqual({ type: "all" });
  });

  it("rejects dangling operators", () => {
    expect(() => parseFilter("#Work &")).toThrow();
    expect(() => parseFilter("| overdue")).toThrow();
    expect(() => parseFilter("!")).toThrow();
  });

  it("rejects unterminated quotes and parens", () => {
    expect(() => parseFilter('#"Unterminated')).toThrow();
    expect(() => parseFilter("(overdue")).toThrow();
  });

  it("rejects unknown terms", () => {
    expect(() => parseFilter("frobnicate")).toThrow();
    expect(() => parseFilter("p5")).toThrow();
  });

  // ─── French keywords (#12) ───

  it("parses French keywords to English semantics", () => {
    expect(parseFilter("aujourd'hui")).toEqual({ type: "keyword", name: "today" });
    expect(parseFilter("demain")).toEqual({ type: "keyword", name: "tomorrow" });
    expect(parseFilter("en retard")).toEqual({ type: "keyword", name: "overdue" });
    expect(parseFilter("terminé")).toEqual({ type: "keyword", name: "completed" });
    expect(parseFilter("ouvert")).toEqual({ type: "keyword", name: "open" });
    expect(parseFilter("sous-tâche")).toEqual({ type: "keyword", name: "subtask" });
    expect(parseFilter("bloqué")).toEqual({ type: "keyword", name: "blocked" });
  });

  it("parses French noField keywords", () => {
    expect(parseFilter("sans date")).toEqual({ type: "noField", field: "date" });
    expect(parseFilter("sans projet")).toEqual({ type: "noField", field: "project" });
    expect(parseFilter("sans étiquette")).toEqual({ type: "noField", field: "labels" });
  });

  it("does not confuse après-midi with après-demain", () => {
    // "après-midi" is a keyword (afternoon), "après-demain" a date value
    expect(parseFilter("après-midi")).toEqual({ type: "keyword", name: "afternoon" });
    expect(parseFilter("due = après-demain")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "day after tomorrow" },
    });
  });

  it("parses French date values after operators", () => {
    expect(parseFilter("due = aujourd'hui")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "today" },
    });
    expect(parseFilter("due = demain")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "tomorrow" },
    });
    expect(parseFilter("due = vendredi")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "friday" },
    });
    expect(parseFilter("due = hier")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "yesterday" },
    });
  });

  it("parses French date phrases as relative values (B81)", () => {
    // They used to become the absolute date of the day the block was read:
    // the filter then kept selecting that date on the following days.
    expect(parseFilter("due = ce soir")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "today" },
    });
    expect(parseFilter("due = dans 3 jours")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "offset", days: 3, direction: "future" },
    });
    expect(parseFilter("due = il y a 2 jours")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "offset", days: 2, direction: "past" },
    });
    expect(parseFilter("due = après-demain")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "relative", name: "day after tomorrow" },
    });
  });

  it("parses French periods", () => {
    expect(parseFilter("due = cette semaine")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "period", prefix: "this", unit: "week" },
    });
    expect(parseFilter("due = la semaine dernière")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "period", prefix: "last", unit: "week" },
    });
    expect(parseFilter("due = le mois prochain")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "period", prefix: "next", unit: "month" },
    });
    expect(parseFilter("due = ce trimestre")).toEqual({
      type: "comparison",
      field: "due",
      op: "=",
      value: { kind: "period", prefix: "this", unit: "quarter" },
    });
  });

  // ─── assignee / estimate / subtasks ───

  it("parses assignee filters", () => {
    expect(parseFilter("assignee:any")).toEqual({ type: "assignee", value: "any" });
    expect(parseFilter("assignee:none")).toEqual({ type: "assignee", value: "none" });
    expect(parseFilter("assignee:acct-42")).toEqual({ type: "assignee", value: "acct-42" });
    expect(parseFilter("assigné:aucun")).toEqual({ type: "assignee", value: "none" });
    expect(parseFilter("assigné:quelqu'un")).toEqual({ type: "assignee", value: "any" });
  });

  // The spelling OpenTodo's Filters page documents: assigned / unassigned,
  // assigned: me, assigned: <name or email>.
  it("parses the app's own assignment vocabulary", () => {
    expect(parseFilter("assigned")).toEqual({ type: "keyword", name: "assigned" });
    expect(parseFilter("unassigned")).toEqual({ type: "keyword", name: "unassigned" });
    expect(parseFilter("assigné")).toEqual({ type: "keyword", name: "assigned" });
    expect(parseFilter("non assigné")).toEqual({ type: "keyword", name: "unassigned" });
    expect(parseFilter("assigned: me")).toEqual({ type: "assignee", value: "me" });
    expect(parseFilter("assigned:me")).toEqual({ type: "assignee", value: "me" });
    expect(parseFilter("assigned: moi")).toEqual({ type: "assignee", value: "me" });
    expect(parseFilter("assigned: Sam")).toEqual({ type: "assignee", value: "sam" });
    expect(parseFilter('assigned: "Sam Lee"')).toEqual({ type: "assignee", value: "sam lee" });
    expect(parseFilter("assigned: sam@example.com")).toEqual({
      type: "assignee",
      value: "sam@example.com",
    });
    // Bare `assigned:` is an error, as the Filters page says; a name with a
    // space has to be quoted.
    expect(() => parseFilter("assigned:")).toThrow();
    expect(() => parseFilter("assigned: ")).toThrow();
    expect(() => parseFilter("assigned: Sam Lee")).toThrow();
  });

  it("keeps `assigné = Alice` a comparison while `assigné` is a keyword", () => {
    expect(parseFilter("assigné = Alice")).toEqual({ type: "assignee", value: "alice" });
    expect(parseFilter("assigned = Alice")).toEqual({ type: "assignee", value: "alice" });
  });

  it("parses estimate filters", () => {
    expect(parseFilter("estimate:30")).toEqual({ type: "estimate", op: "=", minutes: 30 });
    expect(parseFilter("estimate:2h")).toEqual({ type: "estimate", op: "=", minutes: 120 });
    expect(parseFilter("estimate > 30")).toEqual({ type: "estimate", op: ">", minutes: 30 });
    expect(parseFilter("estimation <= 45m")).toEqual({ type: "estimate", op: "<=", minutes: 45 });
    expect(parseFilter("estimate < 1 hour")).toEqual({ type: "estimate", op: "<", minutes: 60 });
  });

  it("parses subtask and estimate keywords", () => {
    expect(parseFilter("has subtasks")).toEqual({ type: "keyword", name: "has subtasks" });
    expect(parseFilter("no subtasks")).toEqual({ type: "noField", field: "subtasks" });
    expect(parseFilter("avec sous-tâche")).toEqual({ type: "keyword", name: "has subtasks" });
    expect(parseFilter("sans sous-tâche")).toEqual({ type: "noField", field: "subtasks" });
    expect(parseFilter("no estimate")).toEqual({ type: "noField", field: "estimate" });
    expect(parseFilter("sans estimation")).toEqual({ type: "noField", field: "estimate" });
  });

  it("rejects a malformed estimate value", () => {
    expect(() => parseFilter("estimate:abc")).toThrow();
  });

  it("keeps English semantics: French keyword evaluates identically", () => {
    // Sanity: the alias maps to the same node as the English original
    expect(parseFilter("aujourd'hui")).toEqual(parseFilter("today"));
    expect(parseFilter("demain & !terminé")).toEqual(parseFilter("tomorrow & !completed"));
  });

  // ─── One condition per line ───

  it("treats a line break between two terms as an and", () => {
    expect(parseFilter("search:milk\ndue = today")).toEqual(parseFilter("search:milk & due = today"));
    expect(parseFilter("overdue\nno project\np1")).toEqual(parseFilter("overdue & no project & p1"));
    expect(parseFilter("#Work\r\n@urgent")).toEqual(parseFilter("#Work & @urgent"));
  });

  it("keeps an explicit operator on the next line working", () => {
    expect(parseFilter("due = today\n| overdue")).toEqual(parseFilter("due = today | overdue"));
    expect(parseFilter("due = today\n& p1")).toEqual(parseFilter("due = today & p1"));
    expect(parseFilter("(due = today\noverdue)")).toEqual(parseFilter("due = today & overdue"));
  });

  it("ends a period or a date phrase at the line break", () => {
    expect(parseFilter("due = this week\np1")).toEqual(parseFilter("due = this week & p1"));
    expect(parseFilter("due = dans 3 jours\np1")).toEqual(parseFilter("due = dans 3 jours & p1"));
  });

  it("ends a multi-word value at the line break", () => {
    expect(parseFilter("search:milk\ndue = today")).toEqual({
      type: "and",
      left: { type: "search", field: "both", text: "milk" },
      right: {
        type: "comparison",
        field: "due",
        op: "=",
        value: { kind: "relative", name: "today" },
      },
    });
    expect(parseFilter("section:In progress\n!completed")).toEqual(parseFilter("section:In progress & !completed"));
  });

  it("rejects two terms on one line with no operator", () => {
    expect(() => parseFilter("search:milk due = today")).toThrow();
  });
});

// ─── Conformite API 1.32 : vocabulaire des filtres de l'app (28/12/2026) ───

describe("parseFilter - vocabulaire de l'app", () => {
  it("lit les mots-cles de l'app", () => {
    expect(parseFilter("origin")).toEqual({ type: "keyword", name: "origin" });
    expect(parseFilter("origine")).toEqual({ type: "keyword", name: "origin" });
    expect(parseFilter("notes")).toEqual({ type: "keyword", name: "notes" });
    expect(parseFilter("energy")).toEqual({ type: "keyword", name: "energy" });
    expect(parseFilter("énergie")).toEqual({ type: "keyword", name: "energy" });
    expect(parseFilter("sector")).toEqual({ type: "keyword", name: "sector" });
    expect(parseFilter("carried")).toEqual({ type: "keyword", name: "carried" });
    expect(parseFilter("billable")).toEqual({ type: "keyword", name: "billable" });
    expect(parseFilter("facturable")).toEqual({ type: "keyword", name: "billable" });
    expect(parseFilter("request")).toEqual({ type: "keyword", name: "request" });
    expect(parseFilter("area")).toEqual({ type: "keyword", name: "area" });
    expect(parseFilter("tracked")).toEqual({ type: "keyword", name: "tracked" });
    expect(parseFilter("suivi")).toEqual({ type: "keyword", name: "tracked" });
    expect(parseFilter("tracked occurrence")).toEqual({
      type: "keyword",
      name: "tracked occurrence",
    });
  });

  it("lit les 'no ...' ajoutes", () => {
    expect(parseFilter("no origin")).toEqual({ type: "noField", field: "origin" });
    expect(parseFilter("sans origine")).toEqual({ type: "noField", field: "origin" });
    expect(parseFilter("no notes")).toEqual({ type: "noField", field: "notes" });
    expect(parseFilter("no energy")).toEqual({ type: "noField", field: "energy" });
    expect(parseFilter("no sector")).toEqual({ type: "noField", field: "sector" });
    expect(parseFilter("no section")).toEqual({ type: "noField", field: "section" });
  });

  it("lit origin:, request:, sector: et workspace:", () => {
    expect(parseFilter("origin: github")).toEqual({ type: "origin", value: "github" });
    expect(parseFilter("origin:Obsidian")).toEqual({ type: "origin", value: "obsidian" });
    expect(parseFilter("request: new")).toEqual({ type: "request", value: "new" });
    expect(parseFilter("request: waiting")).toEqual({ type: "request", value: "waiting" });
    expect(() => parseFilter("request: bogus")).toThrow(/bogus/);
    expect(parseFilter("sector: this week")).toEqual({
      type: "sector",
      value: { kind: "period", prefix: "this", unit: "week" },
    });
    expect(parseFilter("sector: next month")).toEqual({
      type: "sector",
      value: { kind: "period", prefix: "next", unit: "month" },
    });
    expect(parseFilter("sector: cette semaine")).toEqual({
      type: "sector",
      value: { kind: "period", prefix: "this", unit: "week" },
    });
    expect(parseFilter("sector: 2026-W44")).toEqual({
      type: "sector",
      value: { kind: "raw", period: "2026-W44" },
    });
    expect(parseFilter("sector: 2026-11")).toEqual({
      type: "sector",
      value: { kind: "raw", period: "2026-11" },
    });
    expect(parseFilter("sector: 2026-q4")).toEqual({
      type: "sector",
      value: { kind: "raw", period: "2026-Q4" },
    });
    expect(() => parseFilter("sector: last week")).toThrow();
    expect(() => parseFilter("sector: bientot")).toThrow();
    expect(parseFilter("workspace: Home")).toEqual({ type: "workspace", name: "Home" });
    expect(parseFilter('workspace: "Side projects"')).toEqual({
      type: "workspace",
      name: "Side projects",
    });
  });

  it("lit tracked avec une duree", () => {
    expect(parseFilter("tracked > 1h")).toEqual({
      type: "tracked",
      occurrence: false,
      op: ">",
      minutes: 60,
    });
    expect(parseFilter("tracked occurrence <= 30m")).toEqual({
      type: "tracked",
      occurrence: true,
      op: "<=",
      minutes: 30,
    });
    expect(parseFilter("tracked = 0")).toEqual({
      type: "tracked",
      occurrence: false,
      op: "=",
      minutes: 0,
    });
    // A period after the word is not a duration: the bare keyword then the
    // rest of the filter, as before.
    expect(parseFilter("tracked & open")).toEqual({
      type: "and",
      left: { type: "keyword", name: "tracked" },
      right: { type: "keyword", name: "open" },
    });
  });

  it("lit les champs personnalises", () => {
    expect(parseFilter("cost > 100")).toEqual({
      type: "customField",
      name: "cost",
      op: ">",
      value: { kind: "number", value: 100, raw: "100" },
    });
    expect(parseFilter("cost <= 99.5")).toEqual({
      type: "customField",
      name: "cost",
      op: "<=",
      value: { kind: "number", value: 99.5, raw: "99.5" },
    });
    expect(parseFilter('"Order date" <= friday')).toEqual({
      type: "customField",
      name: "Order date",
      op: "<=",
      value: { kind: "date", value: { kind: "relative", name: "friday" }, raw: "friday" },
    });
    expect(parseFilter("paid = true")).toEqual({
      type: "customField",
      name: "paid",
      op: "=",
      value: { kind: "bool", value: true, raw: "true" },
    });
    expect(parseFilter('client = "Acme"')).toEqual({
      type: "customField",
      name: "client",
      op: "=",
      value: { kind: "text", value: "Acme", raw: "Acme" },
    });
    expect(parseFilter("no client")).toEqual({ type: "noCustomField", name: "client" });
    // A grammar word is reached only quoted; bare it keeps its own meaning.
    expect(parseFilter("no date")).toEqual({ type: "noField", field: "date" });
    expect(parseFilter('"due" <= tomorrow')).toEqual({
      type: "customField",
      name: "due",
      op: "<=",
      value: { kind: "date", value: { kind: "relative", name: "tomorrow" }, raw: "tomorrow" },
    });
    // `raw` garde le litteral tel quel : une valeur de champ texte qui
    // ressemble a une date ou un nombre (`when = today`, `ref = 12345`) est
    // lue comme une date ou un nombre, mais le texte tape reste disponible.
    expect(parseFilter("when = today")).toEqual({
      type: "customField",
      name: "when",
      op: "=",
      value: { kind: "date", value: { kind: "relative", name: "today" }, raw: "today" },
    });
    expect(parseFilter("ref = 12345")).toEqual({
      type: "customField",
      name: "ref",
      op: "=",
      value: { kind: "number", value: 12345, raw: "12345" },
    });
    expect(() => parseFilter("no due")).toThrow();
    expect(() => parseFilter("budget")).toThrow();
  });
});
