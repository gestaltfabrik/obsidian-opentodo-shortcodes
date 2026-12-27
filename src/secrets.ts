/**
 * Obsidian's secret setting stores the secret's *name* (a keychain id), not
 * its value — the value must be read back from `app.secretStorage`. Installs
 * created before that field was a secret still hold the raw token, so a
 * failed lookup falls back to the stored string.
 */
export interface SecretLookup {
  getSecret(id: string): string | null;
}

/**
 * Whether a stored value is a token written in plain text (an install made
 * before the field was a secret) rather than the name of a keychain entry.
 * OpenTodo tokens start with `ot_` (or `otw_` when limited to some
 * workspaces); older ones are long random strings with no space.
 */
function looksLikeToken(value: string): boolean {
  return /^otw?_/.test(value) || (value.length >= 32 && !/\s/.test(value));
}

export function resolveApiToken(storage: SecretLookup | undefined, value: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  const secret = storage?.getSecret(raw);
  if (secret) return secret;
  // The keychain does not know this name (a synced vault on another device,
  // a deleted secret): sending the *name* as a bearer token made every request
  // answer 401 "invalid token". Only a plain-text token falls back.
  return looksLikeToken(raw) ? raw : "";
}
