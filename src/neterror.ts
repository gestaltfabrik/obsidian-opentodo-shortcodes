/**
 * Error helpers: the message of a thrown value, and the detection of a failed
 * exchange - network-level failures (offline, DNS, timeout) from the message
 * requestUrl throws, and a 2xx whose body is not the API's JSON (a captive
 * portal, see api.ts). Pure module (no Obsidian import) so the notices, the
 * renderer banner and the offline outbox can use it, and so it can be
 * unit-tested.
 */

/** Message of a thrown value: an Error, a string, anything else. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const NETWORK_ERROR = new RegExp(
  [
    "ERR_INTERNET_DISCONNECTED",
    "ERR_NETWORK_CHANGED",
    "ERR_NAME_NOT_RESOLVED",
    "ERR_CONNECTION_(REFUSED|TIMED_OUT|RESET|CLOSED)",
    "net::ERR",
    "ENOTFOUND",
    "ETIMEDOUT",
    "ECONNREFUSED",
    "EHOSTUNREACH",
    "socket hang up",
    "NetworkError",
    "Failed to fetch",
    "Load failed",
  ].join("|"),
  "i",
);

export function isNetworkError(msg: string): boolean {
  return NETWORK_ERROR.test(msg);
}

/**
 * Phrase of a 2xx whose body is not the JSON the API promises (a captive
 * portal answering in place of the server, see api.ts). Kept as a constant
 * so the thrower and the classification cannot drift apart.
 */
export const INVALID_RESPONSE = "invalid response: body is not JSON";

/**
 * The exchange failed before a usable answer came back: the network is gone,
 * or what answered was not OpenTodo. Both are read as offline - a write waits
 * in the outbox, the block shows its offline banner - instead of surfacing a
 * raw browser error the user cannot act on.
 */
export function isOfflineFailure(msg: string): boolean {
  return isNetworkError(msg) || msg.includes(INVALID_RESPONSE);
}
