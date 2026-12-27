import { describe, it, expect } from "vitest";
import { quoteNameIfNeeded } from "../src/blockbuilder";
import { parseFilter } from "../src/filter/parser";

/**
 * The block builder writes `#project` and `@label` into the filter code. A
 * name it does not quote properly produces code the parser rejects, and the
 * block then shows a filter error instead of a list.
 */
describe("quoteNameIfNeeded", () => {
  const parsed = (prefix: "#" | "@", name: string) =>
    parseFilter(`${prefix}${quoteNameIfNeeded(name)}`);

  it("leaves a plain name alone", () => {
    expect(quoteNameIfNeeded("Work")).toBe("Work");
    expect(quoteNameIfNeeded("urgent")).toBe("urgent");
    expect(quoteNameIfNeeded("Été 2025")).toBe('"Été 2025"');
  });

  it("quotes every name the parser would cut short", () => {
    const names = [
      "R&D",
      "a|b",
      "wow!",
      "(x)",
      "a=b",
      "a<b",
      "a>b",
      "two words",
      'say "hi"',
      "#tag",
      "@me",
      "back\\slash",
    ];
    for (const name of names) {
      expect(parsed("@", name)).toEqual({ type: "label", name });
      expect(parsed("#", name)).toEqual({ type: "project", name, recursive: false });
    }
  });

  it("escapes a quote the way the parser reads it back", () => {
    expect(quoteNameIfNeeded('say "hi"')).toBe('"say \\"hi\\""');
    // A backslash alone needs no quoting (readName keeps it as is); inside
    // quotes it must be escaped or it would swallow the next character.
    expect(quoteNameIfNeeded("back\\slash")).toBe("back\\slash");
    expect(quoteNameIfNeeded("back\\ slash")).toBe('"back\\\\ slash"');
    expect(parsed("@", "back\\ slash")).toEqual({ type: "label", name: "back\\ slash" });
  });

  it("keeps the generated code parseable inside a larger filter", () => {
    const code = `@${quoteNameIfNeeded("R&D")} & p1`;
    expect(parseFilter(code)).toEqual({
      type: "and",
      left: { type: "label", name: "R&D" },
      right: { type: "priority", value: 1 },
    });
    // What the builder used to emit: `&` ends the term, `D` is left over.
    expect(() => parseFilter("@R&D & p1")).toThrow();
  });
});
