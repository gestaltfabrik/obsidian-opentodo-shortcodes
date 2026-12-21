/**
 * Obsidian's secret setting stores the secret's *name* (a keychain id), not
 * its value — the value must be read back from `app.secretStorage`. Installs
 * created before that field was a secret still hold the raw token, so a
 * failed lookup falls back to the stored string.
 */
export interface SecretLookup {
  getSecret(id: string): string | null;
}

export function resolveApiToken(storage: SecretLookup | undefined, value: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  return storage?.getSecret(raw) ?? raw;
}
