import { Notice } from "obsidian";
import { t } from "./i18n";

/**
 * Network-level failures (offline, DNS, timeout) get a dedicated, clearer
 * message than the raw browser error string.
 */
export function noticeForError(msg: string, fallback: string): void {
  if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_(REFUSED|TIMED_OUT|RESET)|NetworkError|Failed to fetch|Load failed/i.test(msg)) {
    new Notice(t("offline-create"));
  } else {
    new Notice(fallback);
  }
}
