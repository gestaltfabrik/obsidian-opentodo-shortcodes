import type { Task, Project, Label, Section, CustomField, TimeEntry } from "../src/types";
import type { SyncStore } from "../src/sync";

/**
 * Minimal in-memory store implementing SyncStore (the read-only view of
 * SyncEngine used by filters and quickadd). Avoids importing the real
 * engine's network logic.
 */
export class MockSyncEngine implements SyncStore {
  tasks = new Map<string, Task>();
  projects = new Map<string, Project>();
  labels = new Map<string, Label>();
  sections = new Map<string, Section>();
  fields = new Map<string, CustomField>();
  timeEntries = new Map<string, TimeEntry>();
  loaded = true;
  loadError: string | null = null;
  /** The account the `assigned: me` filter matches. */
  myUserId: string | null = null;
  /** Members the `assigned: <name or email>` filter resolves against. */
  members: Array<{ id: string; name?: string; email?: string }> = [];
  /** Workspaces the `workspace: <name>` filter resolves against. */
  workspaces: Array<{ id: string; name: string; default?: boolean }> = [];

  async refresh(): Promise<void> {}
  async retry(): Promise<void> {}

  workspaceIdsByName(name: string): string[] {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return [];
    return this.workspaces.filter((w) => w.name.toLowerCase() === wanted).map((w) => w.id);
  }

  get defaultWorkspaceId(): string | null {
    return this.workspaces.find((w) => w.default === true)?.id ?? null;
  }

  memberIdsByName(name: string): string[] {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return [];
    return this.members
      .filter(
        (m) =>
          (m.name ?? "").toLowerCase() === wanted
          || (m.email ?? "").toLowerCase() === wanted,
      )
      .map((m) => m.id);
  }

  getProjectName(id: string | null): string | null {
    if (!id) return null;
    return this.projects.get(id)?.name ?? null;
  }

  getLabelName(id: string): string | null {
    return this.labels.get(id)?.name ?? null;
  }

  getSectionName(id: string | null): string | null {
    if (!id) return null;
    return this.sections.get(id)?.name ?? null;
  }

  getProjectAncestors(projectId: string): string[] {
    const ids: string[] = [projectId];
    // Same guard as SyncEngine (B89): a cycle of parent_id must not loop.
    const seen = new Set<string>(ids);
    let current = this.projects.get(projectId);
    while (current?.parent_id && !seen.has(current.parent_id)) {
      ids.push(current.parent_id);
      seen.add(current.parent_id);
      current = this.projects.get(current.parent_id);
    }
    return ids;
  }

  findProjectByName(name: string): Project | undefined {
    for (const p of this.projects.values()) {
      if (p.name.toLowerCase() === name.toLowerCase() && !p.deleted_at && !p.archived) return p;
    }
    return undefined;
  }

  findLabelByName(name: string): Label | undefined {
    for (const l of this.labels.values()) {
      if (l.name.toLowerCase() === name.toLowerCase() && !l.deleted_at) return l;
    }
    return undefined;
  }
}

// ─── Fixtures ───

let taskSeq = 0;

export function makeTask(partial: Partial<Task> & { title: string }): Task {
  taskSeq++;
  return {
    id: partial.id ?? `task-${taskSeq}`,
    project_id: null,
    priority: 4,
    due: null,
    labels: [],
    completed_at: null,
    deleted_at: null,
    created_at: Date.now(),
    ...partial,
  };
}

export function makeProject(partial: Partial<Project> & { name: string }): Project {
  return {
    id: partial.id ?? `proj-${partial.name.toLowerCase()}`,
    parent_id: null,
    deleted_at: null,
    ...partial,
  };
}

export function makeLabel(partial: Partial<Label> & { name: string }): Label {
  return {
    id: partial.id ?? `label-${partial.name.toLowerCase()}`,
    deleted_at: null,
    ...partial,
  };
}

export function makeSection(partial: Partial<Section> & { name: string }): Section {
  return {
    id: partial.id ?? `section-${partial.name.toLowerCase()}`,
    project_id: partial.project_id ?? "proj-work",
    deleted_at: null,
    ...partial,
  };
}

/** Assert date within ±12h of today's local date, robust across midnight. */
export function expectToday(dateStr: string) {
  const d = new Date(dateStr + "T00:00:00").getTime();
  const now = Date.now();
  const diff = Math.abs(d - now);
  if (diff > 36 * 3600 * 1000) {
    throw new Error(`Expected ${dateStr} to be today (local), got ${diff / 3600000}h away`);
  }
}

/** Freeze "today" deterministically for a test block. */
export function withFakeToday(dateISO: string, fn: () => void): void {
  const realNow = Date;
  const fixed = new Date(dateISO).getTime();
  const FakeDate = class extends realNow {
    static now() {
      return fixed;
    }
    static parse(...args: Parameters<typeof Date.parse>) {
      return realNow.parse(...args);
    }
  };
  globalThis.Date = FakeDate as unknown as DateConstructor;
  try {
    fn();
  } finally {
    globalThis.Date = realNow;
  }
}
