import { Notice } from "obsidian";
import { t } from "./i18n";
import { isNetworkError } from "./neterror";

/**
 * Network-level failures (offline, DNS, timeout) get a dedicated, clearer
 * message than the raw browser error string.
 */
export function noticeForError(msg: string, fallback: string): void {
  if (isNetworkError(msg)) {
    new Notice(t("offline-create"));
  } else {
    new Notice(fallback);
  }
}
