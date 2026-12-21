import { describe, it, expect } from "vitest";
import { parseBlockOptions } from "../src/blockoptions";

describe("parseBlockOptions", () => {
  it("parses a plain filter", () => {
    const o = parseBlockOptions("#Work & p1");
    expect(o.filterSource).toBe("#Work & p1");
    expect(o.sortMode).toBeNull();
    expect(o.sortDesc).toBe(false);
    expect(o.subtasks).toBe(false);
    expect(o.sections).toBe(false);
    expect(o.showCompleted).toBe(false);
    expect(o.noinput).toBe(false);
    expect(o.nometa).toBe(false);
  });

  it("parses subtasks and sections flags", () => {
    const o = parseBlockOptions("#Work\nsubtasks\nsections");
    expect(o.subtasks).toBe(true);
    expect(o.sections).toBe(true);
    expect(o.filterSource).toBe("#Work");
  });

  it("parses sort modes", () => {
    expect(parseBlockOptions("sort: due").sortMode).toBe("due");
    expect(parseBlockOptions("sort: priority").sortMode).toBe("priority");
    expect(parseBlockOptions("sort: title").sortMode).toBe("title");
    expect(parseBlockOptions("sort: created").sortMode).toBe("created");
  });

  it("parses sort desc suffix", () => {
    const o = parseBlockOptions("overdue | due = today\nsort: due desc");
    expect(o.sortMode).toBe("due");
    expect(o.sortDesc).toBe(true);
    expect(o.filterSource).toBe("overdue | due = today");
  });

  it("sort without desc is not inverted", () => {
    expect(parseBlockOptions("sort: due").sortDesc).toBe(false);
  });

  it("parses limit and more", () => {
    expect(parseBlockOptions("limit: 5").limit).toBe(5);
    expect(parseBlockOptions("more: 3").more).toBe(3);
  });

  it("parses show: completed", () => {
    const o = parseBlockOptions("#Work\nshow: completed");
    expect(o.showCompleted).toBe(true);
    expect(o.filterSource).toBe("#Work");
  });

  it("unknown show: value is ignored (not passed to the filter)", () => {
    const o = parseBlockOptions("#Work\nshow: bogus");
    expect(o.showCompleted).toBe(false);
    expect(o.filterSource).toBe("#Work");
  });

  it("parses noinput", () => {
    const o = parseBlockOptions("#Work\nnoinput");
    expect(o.noinput).toBe(true);
    expect(o.filterSource).toBe("#Work");
  });

  it("noinput is case-insensitive", () => {
    expect(parseBlockOptions("NOINPUT").noinput).toBe(true);
  });

  it("parses nometa", () => {
    const o = parseBlockOptions("#Work\nnometa");
    expect(o.nometa).toBe(true);
    expect(o.noinput).toBe(false);
    expect(o.filterSource).toBe("#Work");
  });

  it("nometa is case-insensitive", () => {
    expect(parseBlockOptions("NoMeta").nometa).toBe(true);
  });

  it("all options together", () => {
    const o = parseBlockOptions(
      "#Travail & due >= today\nsort: due desc\nmore: 3\nnoinput\nshow: completed\nsections",
    );
    expect(o.filterSource).toBe("#Travail & due >= today");
    expect(o.sortMode).toBe("due");
    expect(o.sortDesc).toBe(true);
    expect(o.more).toBe(3);
    expect(o.noinput).toBe(true);
    expect(o.showCompleted).toBe(true);
    expect(o.sections).toBe(true);
  });
});
