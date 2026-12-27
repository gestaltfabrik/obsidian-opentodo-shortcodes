import { describe, it, expect } from "vitest";
import { resolveApiToken } from "../src/secrets";

function storage(map: Record<string, string>) {
  return { getSecret: (id: string) => map[id] ?? null };
}

describe("resolveApiToken", () => {
  it("returns empty for an empty setting", () => {
    expect(resolveApiToken(storage({}), "")).toBe("");
    expect(resolveApiToken(storage({}), "   ")).toBe("");
  });

  it("reads the secret value when the setting holds a secret name", () => {
    const s = storage({ "opentodo-token": "ot_secret_value" });
    expect(resolveApiToken(s, "opentodo-token")).toBe("ot_secret_value");
  });

  it("falls back to the stored string (legacy plaintext token)", () => {
    const s = storage({ "opentodo-token": "ot_secret_value" });
    const legacy = "ot_legacy_plain_token_0123456789";
    expect(resolveApiToken(s, legacy)).toBe(legacy);
    // Tokens from before the ot_ prefix: long random strings, no space.
    const old = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";
    expect(resolveApiToken(s, old)).toBe(old);
  });

  it("reads a secret name the keychain does not know as no token", () => {
    // A synced vault where the secret was never created on this device: the
    // stored value is the keychain's *name*. Sending it as a bearer token made
    // every request answer 401 "invalid token".
    expect(resolveApiToken(storage({}), "opentodo-token")).toBe("");
    expect(resolveApiToken(storage({ other: "x" }), "mon-jeton-opentodo")).toBe("");
  });

  it("trims the stored value before resolving", () => {
    const s = storage({ "opentodo-token": "ot_secret_value" });
    expect(resolveApiToken(s, "  opentodo-token ")).toBe("ot_secret_value");
  });

  it("falls back when the secret storage is unavailable", () => {
    const legacy = "ot_averylonglegacytokenvalue0123456";
    expect(resolveApiToken(undefined, legacy)).toBe(legacy);
    expect(resolveApiToken(undefined, "opentodo-token")).toBe("");
  });
});
