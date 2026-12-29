/**
 * Server URL normalization, shared by the API client and the settings tab.
 * Kept free of Obsidian imports so it can be unit-tested directly (same rule
 * as blockoptions.ts and grouping.ts).
 *
 * Trims the value, adds `https://` when no scheme was typed, and drops the
 * trailing slashes so paths can simply be appended.
 */
export function normalizeServerUrl(raw: string): string {
  let url = raw.trim();
  // Nothing typed (or only spaces): there is no server address, and the
  // scheme alone ("https:") would read as a configured address.
  if (url === "") return "";
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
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
