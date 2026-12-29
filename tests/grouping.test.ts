import { describe, it, expect } from "vitest";
import { groupBySection } from "../src/grouping";
import { sectionOf } from "../src/filter/evaluator";
import { splitRoots } from "../src/tasklist";
import { MockSyncEngine, makeTask } from "./helpers";

const titles = (tasks: { title: string }[]) => tasks.map((t) => t.title);

describe("groupBySection", () => {
  it("indents a subtask under its parent when the parent is a root", () => {
    const parent = makeTask({ title: "parent", section_id: "s1" });
    const child = makeTask({ title: "child", parent_id: parent.id, section_id: "s1" });
    const groups = groupBySection([parent, child], true);

    expect(groups).toHaveLength(1);
    expect(groups[0].sectionId).toBe("s1");
    expect(titles(groups[0].roots)).toEqual(["parent"]);
    expect(titles(groups[0].children.get(parent.id) ?? [])).toEqual(["child"]);
  });

  it("keeps a subtask whose parent did not match as a root of its own", () => {
    // The filter matched the subtask only (its parent is absent): it used to
    // vanish from a sections block while the flat list showed it.
    const orphan = makeTask({ title: "orphan", parent_id: "missing-parent", section_id: "s1" });
    const other = makeTask({ title: "other", section_id: "s1" });
    const groups = groupBySection([other, orphan], true);

    expect(groups).toHaveLength(1);
    expect(titles(groups[0].roots)).toEqual(["other", "orphan"]);
    expect(groups[0].children.size).toBe(0);
  });

  it("flattens a grandchild to a root, like the flat list", () => {
    const parent = makeTask({ title: "parent" });
    const child = makeTask({ title: "child", parent_id: parent.id });
    const grandchild = makeTask({ title: "grandchild", parent_id: child.id });
    const groups = groupBySection([parent, child, grandchild], true);

    expect(titles(groups[0].roots)).toEqual(["parent", "grandchild"]);
    expect(titles(groups[0].children.get(parent.id) ?? [])).toEqual(["child"]);
  });

  it("puts the tasks with no section first, then the sections in order", () => {
    const noSection = makeTask({ title: "loose" });
    const second = makeTask({ title: "in s2", section_id: "s2" });
    const first = makeTask({ title: "in s1", section_id: "s1" });
    const groups = groupBySection([second, noSection, first], true);

    expect(groups.map((g) => g.sectionId)).toEqual([null, "s2", "s1"]);
    expect(titles(groups[0].roots)).toEqual(["loose"]);
  });

  it("flattens everything when the subtasks option is off", () => {
    const parent = makeTask({ title: "parent" });
    const child = makeTask({ title: "child", parent_id: parent.id });
    const groups = groupBySection([parent, child], false);

    expect(titles(groups[0].roots)).toEqual(["parent", "child"]);
    expect(groups[0].children.size).toBe(0);
  });

  it("takes the roots and the children from the flat list's rule (splitRoots)", () => {
    // One implementation for both render paths: the sections cannot drift
    // away from the flat list again (B9, B27).
    const parent = makeTask({ title: "parent", section_id: "s1" });
    const child = makeTask({ title: "child", parent_id: parent.id, section_id: "s1" });
    const orphan = makeTask({ title: "orphan", parent_id: "gone", section_id: "s1" });
    const tasks = [parent, child, orphan];

    const { roots, children } = splitRoots(tasks, true);
    const groups = groupBySection(tasks, true);

    expect(titles(groups[0].roots)).toEqual(titles(roots));
    expect([...groups[0].children.keys()]).toEqual([...children.keys()]);
    expect(titles(groups[0].children.get(parent.id) ?? [])).toEqual(
      titles(children.get(parent.id) ?? []),
    );
  });

  it("groups subtasks under their parent's section, not their own", () => {
    const parent = makeTask({ title: "parent", section_id: "s1" });
    // A subtask carries a section of its own: it still hangs under its parent.
    const child = makeTask({ title: "child", parent_id: parent.id, section_id: "s2" });
    const groups = groupBySection([parent, child], true);

    expect(groups.map((g) => g.sectionId)).toEqual(["s1"]);
    expect(titles(groups[0].children.get(parent.id) ?? [])).toEqual(["child"]);
  });

  it("groupe sur la section vivante, comme le filtre (B90)", () => {
    // Le rendu regroupait sur le section_id brut et affichait donc un en-tete
    // au nom d'une section supprimee, archivee ou d'un autre projet, alors
    // que `no section` la compte deja comme sans section.
    const engine = new MockSyncEngine();
    engine.projects.set("work", { id: "work", name: "Work", parent_id: null, deleted_at: null });
    engine.projects.set("home", { id: "home", name: "Home", parent_id: null, deleted_at: null });
    engine.sections.set("live", { id: "live", name: "Live", project_id: "work", deleted_at: null });
    engine.sections.set("gone", {
      id: "gone",
      name: "Ancienne",
      project_id: "work",
      deleted_at: Date.now(),
    });
    engine.sections.set("foreign", { id: "foreign", name: "Courses", project_id: "home", deleted_at: null });

    const live = makeTask({ title: "live", project_id: "work", section_id: "live" });
    const gone = makeTask({ title: "gone", project_id: "work", section_id: "gone" });
    const foreign = makeTask({ title: "foreign", project_id: "work", section_id: "foreign" });
    const none = makeTask({ title: "none", project_id: "work" });

    const groups = groupBySection([live, gone, foreign, none], false, (task) =>
      sectionOf(task, engine)?.id ?? null,
    );
    expect(groups.map((g) => g.sectionId)).toEqual([null, "live"]);
    expect(titles(groups[0].roots)).toEqual(["gone", "foreign", "none"]);
    expect(titles(groups[1].roots)).toEqual(["live"]);
  });
});
