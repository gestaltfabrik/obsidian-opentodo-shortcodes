import type { Task, Project, Label, Section, CustomField, TimeEntry } from "./types";

/**
 * What a Task, Project, Label or Section looks like when a field never
 * arrived, and the one place a partial update is folded into an entity.
 *
 * Kept free of Obsidian imports so it can be unit-tested directly (same rule
 * as blockoptions.ts and grouping.ts). Every entity that enters the store goes
 * through `normalize*` here: the types declare those fields required, and this
 * is what makes that true at runtime for a REST answer, a cache written by an
 * older version, or a sync op that names an entity this device never saw.
 */

/**
 * Empty task used when a sync op names something this device has never seen
 * (created on another device while the plugin was not running, or a field the
 * server never sent). The defaults keep the untouched fields usable instead of
 * `undefined`: a task without `due` read as "has no date" by one filter and
 * "not this" by another, and a missing `title` made the `search:` filter throw
 * and took the whole block down. The server refuses empty titles, so
 * `title: ""` only ever means "not received yet".
 */
export function blankTask(id: string): Task {
  return {
    id,
    title: "",
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: 0,
  };
}

export function blankProject(id: string): Project {
  return { id, name: "", parent_id: null, deleted_at: null };
}

export function blankLabel(id: string): Label {
  return { id, name: "", deleted_at: null };
}

export function blankSection(id: string): Section {
  return { id, name: "", project_id: "", deleted_at: null };
}

export function blankField(id: string): CustomField {
  return { id, name: "", type: "", deleted_at: null };
}

export function blankTimeEntry(id: string): TimeEntry {
  return { id, started_at: 0, ended_at: null, deleted_at: null };
}

/**
 * Fold a partial update into an entity, in place: the store hands out
 * references to its objects, so replacing one would leave readers pointing at
 * the old copy. A field set to `undefined` is not part of the patch (a partial
 * built from an object literal carries a key for every property it names).
 */
export function patchEntity<T extends object>(target: T, patch: Partial<T>): T {
  for (const key of Object.keys(patch) as Array<keyof T>) {
    const value = patch[key];
    if (value !== undefined) target[key] = value;
  }
  return target;
}

/**
 * Fold one operation's field into an entity, in place.
 *
 * A task's custom field values travel one key at a time: the server writes one
 * operation per key, named `fields.<field id>` (docs, Task fields: "merged into
 * the existing values, one operation per key"; the sync log's
 * `task.fields.<id>`). Writing that name as a flat property on the task left
 * `task.fields` untouched, so a filter on the field kept reading the old value
 * until a REST reload: ticking the box in the app changed nothing in a block
 * until Obsidian was restarted (B97). `fields` itself (the whole object, as
 * REST answers it) still replaces the map through `patchEntity`.
 */
export function patchOp<T extends object>(target: T, field: string, value: unknown): T {
  const nested = /^fields\.(.+)$/.exec(field);
  if (!nested) return patchEntity(target, { [field]: value } as Partial<T>);
  const holder = target as { fields?: Record<string, unknown> };
  // A new object, not a mutation: the store hands out references to the
  // entity, and a reader may be comparing the map it saw last time.
  holder.fields = { ...(holder.fields ?? {}), [nested[1]]: value };
  return target;
}

/** A complete task: the blank one, with whatever `raw` carries on top. */
export function normalizeTask(raw: Partial<Task> & { id: string }): Task {
  return patchEntity(blankTask(raw.id), raw);
}

export function normalizeProject(raw: Partial<Project> & { id: string }): Project {
  return patchEntity(blankProject(raw.id), raw);
}

export function normalizeLabel(raw: Partial<Label> & { id: string }): Label {
  return patchEntity(blankLabel(raw.id), raw);
}

export function normalizeSection(raw: Partial<Section> & { id: string }): Section {
  return patchEntity(blankSection(raw.id), raw);
}

export function normalizeField(raw: Partial<CustomField> & { id: string }): CustomField {
  return patchEntity(blankField(raw.id), raw);
}

export function normalizeTimeEntry(raw: Partial<TimeEntry> & { id: string }): TimeEntry {
  return patchEntity(blankTimeEntry(raw.id), raw);
}
