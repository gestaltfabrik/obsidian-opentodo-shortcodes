import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { parseQuickAdd } from "../src/quickadd";
import { MockSyncEngine, makeProject, makeLabel } from "./helpers";

// Freeze "today" at Saturday 2026-12-05, 12:00 local.
const FAKE_NOW = new Date(2026, 11, 5, 12, 0, 0).getTime();
const realDateNow = Date.now;

beforeAll(() => {
  Date.now = () => FAKE_NOW;
});

afterAll(() => {
  Date.now = realDateNow;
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
    const r = parseQuickAdd("Call the client", engine as never);
    expect(r.title).toBe("Call the client");
    expect(r.projectId).toBeNull();
    expect(r.due).toBeNull();
    expect(r.labels).toEqual([]);
    expect(r.priority).toBeNull();
  });

  it("extracts a known project with #", () => {
    const r = parseQuickAdd("Call the client #Work", engine as never);
    expect(r.title).toBe("Call the client");
    expect(r.projectId).toBe(work.id);
  });

  it("extracts a project with spaces using #\"...\"", () => {
    const r = parseQuickAdd('Task #"Side Project"', engine as never);
    expect(r.title).toBe("Task");
    expect(r.projectId).toBe(sideProject.id);
  });

  it("keeps an unknown #project in the title", () => {
    const r = parseQuickAdd("Task #Nope", engine as never);
    expect(r.title).toBe("Task #Nope");
    expect(r.projectId).toBeNull();
  });

  it("extracts a known label with @", () => {
    const r = parseQuickAdd("Task @urgent", engine as never);
    expect(r.title).toBe("Task");
    expect(r.labels).toEqual([urgent.id]);
  });

  it("extracts a label with spaces using @\"...\"", () => {
    const r = parseQuickAdd('Task @"low-energy"', engine as never);
    expect(r.title).toBe("Task");
    expect(r.labels).toEqual([lowEnergy.id]);
  });

  it("keeps an unknown @label in the title", () => {
    const r = parseQuickAdd("Task @unknown", engine as never);
    expect(r.title).toBe("Task @unknown");
    expect(r.labels).toEqual([]);
  });

  it("extracts p1–p3 priorities", () => {
    for (const p of [1, 2, 3]) {
      const r = parseQuickAdd(`Task p${p}`, engine as never);
      expect(r.priority).toBe(p);
      expect(r.title).toBe("Task");
    }
  });

  it("p4 is NOT a quickadd priority (stays in title)", () => {
    // The regex only accepts p1-p3 — p4 (default) is not recognized
    const r = parseQuickAdd("Task p4", engine as never);
    expect(r.priority).toBeNull();
    expect(r.title).toBe("Task p4");
  });

  it("extracts English date keywords", () => {
    expect(parseQuickAdd("Task today", engine as never).due).toEqual({ date: "2026-12-05" });
    expect(parseQuickAdd("Task tomorrow", engine as never).due).toEqual({ date: "2026-12-06" });
    expect(parseQuickAdd("Task friday", engine as never).due).toEqual({ date: "2026-12-11" });
    expect(parseQuickAdd("Task monday", engine as never).due).toEqual({ date: "2026-12-07" });
  });

  it("extracts French date keywords", () => {
    expect(parseQuickAdd("Task aujourd'hui", engine as never).due).toEqual({ date: "2026-12-05" });
    expect(parseQuickAdd("Task demain", engine as never).due).toEqual({ date: "2026-12-06" });
    expect(parseQuickAdd("Task après-demain", engine as never).due).toEqual({ date: "2026-12-07" });
    expect(parseQuickAdd("Task vendredi", engine as never).due).toEqual({ date: "2026-12-11" });
    expect(parseQuickAdd("Task lundi", engine as never).due).toEqual({ date: "2026-12-07" });
  });

  it("parses the apostrophe in aujourd'hui", () => {
    // 'aujourd'hui' contains a quote character — the tokenizer must not
    // treat it as a string delimiter
    const r = parseQuickAdd("Rappel aujourd'hui", engine as never);
    expect(r.due).toEqual({ date: "2026-12-05" });
    expect(r.title).toBe("Rappel");
  });

  it("extracts absolute dates", () => {
    expect(parseQuickAdd("Task 2026-12-24", engine as never).due).toEqual({ date: "2026-12-24" });
    expect(parseQuickAdd("Task 24/12/2026", engine as never).due).toEqual({ date: "2026-12-24" });
  });

  it("extracts multiple tokens at once (README example)", () => {
    const r = parseQuickAdd("Call the client #Work @urgent p2 tomorrow", engine as never);
    expect(r.title).toBe("Call the client");
    expect(r.projectId).toBe(work.id);
    expect(r.labels).toEqual([urgent.id]);
    expect(r.priority).toBe(2);
    expect(r.due).toEqual({ date: "2026-12-06" });
  });

  it("handles quoted words in the title", () => {
    // The tokenizer strips quotes from title words (quotes are reserved
    // for #\"...\" and @\"...\"); documented actual behavior.
    const r = parseQuickAdd('Say "hello world" tomorrow', engine as never);
    expect(r.title).toBe("Say hello world");
    expect(r.due).toEqual({ date: "2026-12-06" });
  });

  it("weekday tokens that look like titles stay when unknown", () => {
    // 'mardi' is known; a made-up word is not
    const r = parseQuickAdd("Flurbnarf", engine as never);
    expect(r.title).toBe("Flurbnarf");
    expect(r.due).toBeNull();
  });

  it("is case-insensitive on project names", () => {
    const r = parseQuickAdd("Task #work", engine as never);
    expect(r.projectId).toBe(work.id);
  });
});
