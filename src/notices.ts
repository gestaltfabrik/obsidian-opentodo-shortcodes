import { Notice } from "obsidian";
import { t, tf } from "./i18n";
import { isOfflineFailure, errorMessage } from "./neterror";

/**
 * Failures that mean "the server could not be reached properly" (offline, DNS,
 * timeout, or an answer that is not the API's JSON) get a dedicated, clearer
 * message than the raw browser error string.
 */
export function noticeForError(msg: string, fallback: string): void {
  if (isOfflineFailure(msg)) {
    new Notice(t("offline-create"));
  } else {
    new Notice(fallback);
  }
}

/** Message templates of a failed write ("Update failed: …"). */
export type FailureKey = "create-failed" | "update-failed";

/**
 * Report a failed write: the message template of `key` filled with the error
 * message, or the clearer offline notice when the network is gone. One call
 * replaces the catch -> msg -> noticeForError dance the callers repeated.
 * Returns the message it reported, for callers that also log or rethrow.
 */
export function noticeForFailure(e: unknown, key: FailureKey): string {
  const msg = errorMessage(e);
  noticeForError(msg, tf(key)(msg));
  return msg;
}
