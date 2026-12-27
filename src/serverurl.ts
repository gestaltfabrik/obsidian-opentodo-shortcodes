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
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    url = "https://" + url;
  }
  return url.replace(/\/+$/, "");
}
