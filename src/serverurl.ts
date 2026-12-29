/**
 * Server URL normalization, shared by the API client and the settings tab.
 * Kept free of Obsidian imports so it can be unit-tested directly (same rule
 * as blockoptions.ts and grouping.ts).
 *
 * Trims the value, adds `https://` when no scheme was typed, and drops the
 * trailing slashes so paths can simply be appended.
 */
/** A scheme at the start of a URL, whatever its case ("HTTPS://host"). */
const SCHEME = /^([a-z][a-z0-9+.-]*):\/\//i;

export function normalizeServerUrl(raw: string): string {
  let url = raw.trim();
  // Nothing typed (or only spaces): there is no server address, and the
  // scheme alone ("https:") would read as a configured address.
  if (url === "") return "";
  const scheme = SCHEME.exec(url);
  if (scheme) {
    // The case of the scheme does not change the address: without this,
    // "HTTPS://host" was read as a scheme-less address and prefixed, giving
    // "https://HTTPS://host", and "HTTPS://" alone became "https://HTTPS:",
    // which passed for a configured server (B91, the B88 hole reopened).
    const name = scheme[1].toLowerCase();
    // Another scheme (ftp://, obsidian://): not a server this plugin can call.
    if (name !== "http" && name !== "https") return "";
    url = name + "://" + url.slice(scheme[0].length);
  } else {
    url = "https://" + url;
  }
  url = url.replace(/\/+$/, "");
  // The scheme with nothing after it ("https://" or "http://", which the
  // trailing-slash cleanup leaves as "https:" / "http:") is not an address
  // either: it used to pass for a configured server, and every request went
  // out on "https:/api/v1/sync" (B88).
  if (url === "https:" || url === "http:") return "";
  return url;
}
