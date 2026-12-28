import { App, Notice } from "obsidian";
import { t, tf } from "./i18n";
import { noticeForFailure } from "./notices";
import { NameModal } from "./namemodal";
import { listNames } from "./autocomplete";
import type { SyncEngine } from "./sync";

/** The entity a token creation produced: enough to complete a token or to
 * select the new project/label, without looking it up by name (the store may
 * hold an archived entity of the same name). */
export interface CreatedToken {
  id: string;
  name: string;
}

/**
 * Idempotency keys of the last creation attempt, per "#name"/"@name", kept
 * for a short window only: when a creation fails the POST may still have
 * succeeded server-side (lost response), so the retry has to carry the same
 * key to get that entity back instead of a duplicate. Once the entity exists
 * the entry is dropped: creating the same name again later is a new attempt.
 */
const RETRY_WINDOW_MS = 120_000;
const retryKeys = new Map<string, { key: string; at: number }>();

/**
 * A "#name" / "@name" retry. The name is compared as typed (trimmed only):
 * the server answers 409 idempotency_conflict when one key is reused for a
 * create with a different body, so "Jardin" and "jardin" must not share a
 * key - the creation would fail outright instead of making a duplicate.
 */
function retryId(prefix: "#" | "@", name: string): string {
  return prefix + name.trim();
}

/** The Idempotency-Key of this attempt: the held one inside the retry
 * window, a fresh one otherwise. */
function keyFor(prefix: "#" | "@", name: string): string {
  const id = retryId(prefix, name);
  const now = Date.now();
  for (const [k, v] of retryKeys) {
    if (now - v.at > RETRY_WINDOW_MS) retryKeys.delete(k);
  }
  const held = retryKeys.get(id);
  if (held) {
    held.at = now;
    return held.key;
  }
  const key = crypto.randomUUID();
  retryKeys.set(id, { key, at: now });
  return key;
}

/**
 * Create the entity a token names: `#` a project, `@` a label. Shared by
 * the autocomplete popup ("+ Create « name »") and the two palette
 * commands. Returns the created entity once the server has it, so the caller
 * can complete the token, select the new project or attach the new label; a
 * failure is reported by notice and leaves nothing behind (no phantom entity
 * in the store).
 */
export async function createTokenEntity(
  engine: SyncEngine,
  prefix: "#" | "@",
  name: string,
): Promise<CreatedToken | null> {
  const key = keyFor(prefix, name);
  try {
    if (prefix === "#") {
      const project = await engine.pushCreateProject(name, key);
      retryKeys.delete(retryId(prefix, name));
      new Notice(tf("project-created")(project.name));
      return { id: project.id, name: project.name };
    }
    const label = await engine.pushCreateLabel(name, key);
    retryKeys.delete(retryId(prefix, name));
    new Notice(tf("label-created")(label.name));
    return { id: label.id, name: label.name };
  } catch (e: unknown) {
    noticeForFailure(e, "create-failed");
    return null;
  }
}

/**
 * The "Create a project" (#) / "Create a label" (@) dialog: the two palette
 * commands and the task editor (project select, new label chip). One dialog
 * for one creation - both call sites used to build their own NameModal with
 * the same options.
 *
 * `onCreated` runs with the entity the server just created: going back
 * through a name lookup would be ambiguous (an archived project may carry the
 * same name, and it stays out of the autocomplete list).
 */
export function promptCreateToken(
  app: App,
  engine: SyncEngine,
  prefix: "#" | "@",
  onCreated?: (created: CreatedToken) => void,
): void {
  new NameModal(app, {
    title: t(prefix === "#" ? "command.create-project" : "command.create-label"),
    placeholder: t(prefix === "#" ? "create-project.placeholder" : "create-label.placeholder"),
    existing: () => listNames(engine, prefix),
    onSubmit: async (name) => {
      const created = await createTokenEntity(engine, prefix, name);
      if (created) onCreated?.(created);
      return created !== null;
    },
  }).open();
}

/** The `onCreate` callback of attachAutocomplete: true once the entity
 * exists, so the popup completes the token with the typed name. */
export function autocompleteCreate(
  engine: SyncEngine,
): (prefix: "#" | "@", name: string) => Promise<boolean> {
  return async (prefix, name) => (await createTokenEntity(engine, prefix, name)) !== null;
}
