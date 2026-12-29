import { describe, it, expect } from "vitest";
import { normalizeServerUrl } from "../src/serverurl";

describe("normalizeServerUrl", () => {
  it("adds https:// when no scheme was typed", () => {
    expect(normalizeServerUrl("to2.bocan.me")).toBe("https://to2.bocan.me");
  });

  it("keeps an explicit http:// scheme", () => {
    expect(normalizeServerUrl("http://localhost:8080")).toBe("http://localhost:8080");
  });

  it("keeps an explicit https:// scheme", () => {
    expect(normalizeServerUrl("https://to2.bocan.me")).toBe("https://to2.bocan.me");
  });

  it("trims surrounding spaces", () => {
    expect(normalizeServerUrl("  to2.bocan.me  ")).toBe("https://to2.bocan.me");
  });

  it("drops trailing slashes", () => {
    expect(normalizeServerUrl("https://to2.bocan.me/")).toBe("https://to2.bocan.me");
    expect(normalizeServerUrl("to2.bocan.me///")).toBe("https://to2.bocan.me");
  });

  it("keeps a path and drops the slash after it", () => {
    expect(normalizeServerUrl("example.org/opentodo/")).toBe("https://example.org/opentodo");
  });

  it("rend une chaine vide pour un schema seul (B88)", () => {
    // "https://" passait pour une adresse configuree : les requetes partaient
    // sur "https:/api/v1/sync", sans hote.
    expect(normalizeServerUrl("https://")).toBe("");
    expect(normalizeServerUrl("http://")).toBe("");
    expect(normalizeServerUrl("https:///")).toBe("");
    expect(normalizeServerUrl("  https://  ")).toBe("");
  });

  it("lit le schema sans tenir compte de la casse, et refuse les autres (B91)", () => {
    // Le schema n'etait reconnu qu'en minuscules : "HTTPS://hote" etait vu
    // comme une adresse sans schema, donc prefixe, et "HTTPS://" seul donnait
    // "https://HTTPS:", qui passait pour une adresse configuree.
    expect(normalizeServerUrl("HTTPS://to2.bocan.me")).toBe("https://to2.bocan.me");
    expect(normalizeServerUrl("HtTp://localhost:8080")).toBe("http://localhost:8080");
    expect(normalizeServerUrl("HTTPS://")).toBe("");
    expect(normalizeServerUrl("HTTP://")).toBe("");
    expect(normalizeServerUrl("HTTPS:///")).toBe("");
    // Un autre schema n'est pas un serveur que le plugin peut appeler.
    expect(normalizeServerUrl("ftp://example.org")).toBe("");
    expect(normalizeServerUrl("obsidian://open")).toBe("");
  });

  it("keeps an empty value empty instead of leaving the scheme alone (B67)", () => {
    // An empty or whitespace server URL used to normalise to "https:" (the
    // trailing-slash cleanup ate the two slashes), which read as a configured
    // address: a blank field made every poll fail on https:/api/v1/sync.
    expect(normalizeServerUrl("")).toBe("");
    expect(normalizeServerUrl("   ")).toBe("");
    expect(normalizeServerUrl(" \t ")).toBe("");
  });
});
