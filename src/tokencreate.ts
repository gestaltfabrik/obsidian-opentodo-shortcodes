import { Notice } from "obsidian";
import { tf } from "./i18n";
import { noticeForError } from "./notices";
import type { SyncEngine } from "./sync";

/**
 * Create the entity a token names: `#` a project, `@` a label. Shared by
 * the autocomplete popup ("+ Create « name »") and the two palette
 * commands. Returns true once the server has the entity, so the caller can
 * complete the token or close its modal; a failure is reported by notice
 * and leaves nothing behind (no phantom entity in the store).
 */
export async function createTokenEntity(
  engine: SyncEngine,
  prefix: "#" | "@",
  name: string,
): Promise<boolean> {
  try {
    if (prefix === "#") {
      const project = await engine.pushCreateProject(name);
      new Notice(tf("project-created")(project.name));
    } else {
      const label = await engine.pushCreateLabel(name);
      new Notice(tf("label-created")(label.name));
    }
    return true;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    noticeForError(msg, tf("create-failed")(msg));
    return false;
  }
}
