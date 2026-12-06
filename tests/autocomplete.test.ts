import { describe, it, expect } from "vitest";
import { tokenAtCaret, formatAcceptedToken } from "../src/autocomplete";

describe("tokenAtCaret", () => {
  it("detects a #project token at the end of input", () => {
    expect(tokenAtCaret("Tâche #vil", 10)).toEqual({ token: "#vil", start: 6 });
  });

  it("detects a @label token", () => {
    expect(tokenAtCaret("Tâche @urg", 10)).toEqual({ token: "@urg", start: 6 });
  });

  it("detects a token with the caret mid-word", () => {
    expect(tokenAtCaret("Fix #vill", 8)).toEqual({ token: "#vill", start: 4 });
  });

  it("extends right when the caret is right after the prefix", () => {
    expect(tokenAtCaret("Fix #villa now", 5)).toEqual({ token: "#villa", start: 4 });
  });

  it("returns null for plain words", () => {
    expect(tokenAtCaret("Tâche villa", 11)).toBeNull();
  });

  it("returns null for a bare # or @ (no letters yet)", () => {
    expect(tokenAtCaret("Tâche #", 7)).toBeNull();
    expect(tokenAtCaret("Tâche @", 7)).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(tokenAtCaret("", 0)).toBeNull();
  });

  it("handles multiple tokens — picks the one at the caret", () => {
    expect(tokenAtCaret("#a @b #c", 8)).toEqual({ token: "#c", start: 6 });
    expect(tokenAtCaret("#a @b #c", 3)).toEqual({ token: "@b", start: 3 });
  });

  it("quoted token under the caret is detected for further refinement", () => {
    // Inside #"Nom avec espaces": the current word runs to the nearest
    // whitespace around the caret, quotes included.
    expect(tokenAtCaret('Fix #"Nom av', 8)).toEqual({ token: '#"Nom', start: 4 });
  });
});

describe("formatAcceptedToken", () => {
  it("leaves simple names unquoted", () => {
    expect(formatAcceptedToken("#", "Villa")).toBe("#Villa");
    expect(formatAcceptedToken("@", "urgent")).toBe("@urgent");
  });

  it("quotes names with spaces", () => {
    expect(formatAcceptedToken("#", "Projet Maison")).toBe('#"Projet Maison"');
    expect(formatAcceptedToken("@", "à faire")).toBe('@"à faire"');
  });
});
