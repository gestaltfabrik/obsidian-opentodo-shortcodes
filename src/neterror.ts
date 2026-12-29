/**
 * Error helpers: the message of a thrown value, the API's typed error, the
 * detection of a failed exchange - network-level failures (offline, DNS,
 * timeout) from the message requestUrl throws, and a 2xx whose body is not
 * the API's JSON (a captive portal, see api.ts) - and the one classification
 * every write path asks (see classifyError). Pure module (no Obsidian import)
 * so the notices, the renderer banner, the offline outbox and the sync engine
 * can use it, and so it can be unit-tested.
 */

/** Message of a thrown value: an Error, a string, anything else. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * A server answer with an HTTP error status (message kept for the notices).
 * Declared here, not in api.ts, so the classification below can use it
 * without pulling in the Obsidian import api.ts needs (`requestUrl`); api.ts
 * re-exports it for the callers that already import it from there.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /**
     * The server's `error.code` of the {error:{code,message}} envelope, when
     * it gave one: the status alone cannot tell a refused write (403
     * forbidden) from a refused connection (403 insufficient_scope).
     */
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Network failures are recognised from the message requestUrl throws: the
 * English wording of Chromium/Electron and of Node's DNS and socket layers.
 * A failure that matches none of these (another platform, a rewording after
 * an Electron upgrade) is read as a permanent refusal by classifyError: the
 * write is not queued and the error surfaces to the user. Add the new wording
 * here rather than widening the regex.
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

/**
 * What should happen to a write that failed.
 *
 * - retry: no usable answer came back (offline, network error, captive
 *   portal) or the server is momentarily unable to answer (5xx, 429, 408:
 *   restart, reverse proxy waiting for the back-end, too many requests,
 *   request timeout). None of them says anything about the request itself,
 *   so the write waits in the outbox for a later replay.
 * - credentials: 401, and the 403s about the connection itself (a read token,
 *   a session that has to prove itself again, a demo instance) - the token is
 *   bad, or too limited for what the plugin does. The whole queue would fail
 *   the same way: keep it and leave the user to fix the token.
 * - gone: 404 - the task does not exist on the server any more.
 * - refused: anything else (400, 409, 422, and the 403 of a write the
 *   account's role in a shared project refuses): a permanent refusal of this
 *   op, dropped and reported, and the queue goes on.
 */
export type ErrorKind = "retry" | "credentials" | "gone" | "refused";

/**
 * The 403 codes of an operation's own refusal: the account and its token are
 * fine, the role table of a shared project refuses this write (« a refused
 * write answers 403 forbidden and stores nothing », docs/opentodo-api.txt,
 * Sharing; `not_permitted` is the same refusal for the routes that track
 * what a token created).
 *
 * Every other 403 code is about the connection - `insufficient_scope` (read
 * or agent token on a write or on /sync), `session_required`,
 * `reauth_required`, `demo_restricted`, `token_restricted` (a workspace-limited
 * token used outside its workspaces) - and the whole queue would fail the same
 * way. A 403 without a code (a proxy, a bare status) stays on that side too:
 * keeping the queue is the safe answer when the reason is unknown.
 *
 * Reading every 403 as a credentials failure blocked the whole queue behind
 * one refused op, in silence (B75).
 */
const OP_REFUSAL_CODES = new Set(["forbidden", "not_permitted"]);

/**
 * The one decision every write path asks (create, patch, delete, outbox
 * replay, refresh of a refused task). It used to be written four times with
 * different criteria - a status test here, a message regex there, a 401/403
 * break apart - so fixing one left the others behind (B23, B30).
 */
export function classifyError(e: unknown): ErrorKind {
  if (isOfflineFailure(errorMessage(e))) return "retry";
  if (e instanceof ApiError) {
    if (e.status >= 500 || e.status === 429 || e.status === 408) return "retry";
    if (e.status === 401) return "credentials";
    if (e.status === 403) {
      return e.code !== undefined && OP_REFUSAL_CODES.has(e.code) ? "refused" : "credentials";
    }
    if (e.status === 404) return "gone";
  }
  return "refused";
}
