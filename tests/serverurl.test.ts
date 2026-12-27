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

  it("turns an empty value into the scheme alone (never requested: configured is false)", () => {
    // Behaviour of the moved code, pinned as is: an empty server URL never
    // reaches a request, `OpenTodoAPI.configured` is false for it. The
    // trailing-slash cleanup also eats the two slashes of the bare scheme.
    expect(normalizeServerUrl("")).toBe("https:");
    expect(normalizeServerUrl("   ")).toBe("https:");
  });
});
