/**
 * Network-level failure detection (offline, DNS, timeout) from the error
 * message requestUrl throws. Pure module (no Obsidian import) so both the
 * notices and the offline outbox can use it, and so it can be unit-tested.
 */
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
