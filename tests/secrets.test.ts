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
    expect(resolveApiToken(s, "raw-token-123")).toBe("raw-token-123");
  });

  it("trims the stored value before resolving", () => {
    const s = storage({ "opentodo-token": "ot_secret_value" });
    expect(resolveApiToken(s, "  opentodo-token ")).toBe("ot_secret_value");
  });

  it("falls back when the secret storage is unavailable", () => {
    expect(resolveApiToken(undefined, "raw-token-123")).toBe("raw-token-123");
  });
});
