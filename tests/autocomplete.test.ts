import { describe, it, expect } from "vitest";
import {
  tokenAtCaret,
  formatAcceptedToken,
  listNames,
  createCandidate,
  typedName,
  acceptsPrefix,
  matchNames,
} from "../src/autocomplete";
import { MockSyncEngine } from "./helpers";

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
    // Inside #"Nom avec espaces": an open quote runs to the end of the field,
    // so the whole name being typed is the token.
    expect(tokenAtCaret('Fix #"Nom av', 8)).toEqual({ token: '#"Nom av', start: 4 });
  });

  it("keeps a quoted token whole, spaces included", () => {
    expect(tokenAtCaret('@"urgenta mare"', 16)).toEqual({
      token: '@"urgenta mare"',
      start: 0,
    });
    expect(tokenAtCaret('@"urgenta mare"', 6)).toEqual({
      token: '@"urgenta mare"',
      start: 0,
    });
    expect(tokenAtCaret('Call the client @"urgenta mare" now', 25)).toEqual({
      token: '@"urgenta mare"',
      start: 16,
    });
  });

  it("still finds the next token after a quoted one", () => {
    expect(tokenAtCaret('@"urgenta mare" @x', 18)).toEqual({ token: "@x", start: 16 });
    // Caret right after the closing quote, before the space: the quoted token.
    expect(tokenAtCaret('@"urgenta mare" @x', 15)).toEqual({
      token: '@"urgenta mare"',
      start: 0,
    });
  });

  it("ignores a quoted string with no #/@ prefix", () => {
    expect(tokenAtCaret('say "urgenta mare"', 19)).toBeNull();
  });
});

describe("listNames", () => {
  const engine = () => {
    const e = new MockSyncEngine();
    e.projects.set("p1", { id: "p1", name: "Villa", parent_id: null, deleted_at: null });
    e.projects.set("p2", { id: "p2", name: "Archive", parent_id: null, archived: true, deleted_at: null });
    e.projects.set("p3", { id: "p3", name: "Corbeille", parent_id: null, deleted_at: 123 });
    e.projects.set("p4", { id: "p4", name: "bureau", parent_id: null, deleted_at: null });
    e.labels.set("l1", { id: "l1", name: "urgent", deleted_at: null });
    e.labels.set("l2", { id: "l2", name: "vieux", deleted_at: 5 });
    return e;
  };

  it("lists live project names, sorted", () => {
    expect(listNames(engine(), "#")).toEqual(["bureau", "Villa"]);
  });

  it("lists live label names", () => {
    expect(listNames(engine(), "@")).toEqual(["urgent"]);
  });
});

describe("createCandidate", () => {
  it("offers the trimmed name when nothing matches it", () => {
    expect(createCandidate("  Jardin ", ["Villa"])).toBe("Jardin");
  });

  it("offers nothing under 2 characters (after trim)", () => {
    expect(createCandidate("J", ["Villa"])).toBeNull();
    expect(createCandidate(" J ", ["Villa"])).toBeNull();
    expect(createCandidate("", ["Villa"])).toBeNull();
  });

  it("offers nothing when an existing name matches, ignoring case", () => {
    expect(createCandidate("villa", ["Villa"])).toBeNull();
    expect(createCandidate("URGENT", ["urgent"])).toBeNull();
  });

  it("still offers when only a longer name contains the text", () => {
    expect(createCandidate("Vil", ["Villa"])).toBe("Vil");
  });

  it("offers nothing for a name with no letter (ticket references)", () => {
    expect(createCandidate("42", [])).toBeNull();
    expect(createCandidate("2024", [])).toBeNull();
    expect(createCandidate("42-43", [])).toBeNull();
    expect(createCandidate(" 7 ", [])).toBeNull();
  });

  it("accepts names with letters, accents and digits", () => {
    expect(createCandidate("proj1", [])).toBe("proj1");
    expect(createCandidate("Été", [])).toBe("Été");
    expect(createCandidate("v2", [])).toBe("v2");
  });

  it("offers nothing for a name carrying a quote (unusable in the syntax)", () => {
    expect(createCandidate('"urgent"', [])).toBeNull();
    expect(createCandidate('a"b', [])).toBeNull();
  });
});

describe("typedName", () => {
  it("returns the name with the # / @ prefix removed", () => {
    expect(typedName("@urgent")).toBe("urgent");
    expect(typedName("#villa")).toBe("villa");
  });

  it("drops the quotes of the quoted form, closed or still open", () => {
    expect(typedName('@"urgent"')).toBe("urgent");
    expect(typedName('@"urg')).toBe("urg");
    expect(typedName('#"Projet Maison')).toBe("Projet Maison");
  });

  it("returns an empty name for a lone prefix", () => {
    expect(typedName("@")).toBe("");
    expect(typedName('@"')).toBe("");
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

describe("acceptsPrefix", () => {
  it("offers both kinds when the caller sets no restriction", () => {
    expect(acceptsPrefix("#")).toBe(true);
    expect(acceptsPrefix("@")).toBe(true);
  });

  it("offers only what the caller listed", () => {
    // The subtask modal: a subtask stays in its parent's project, so its
    // title cannot name a project.
    expect(acceptsPrefix("@", ["@"])).toBe(true);
    expect(acceptsPrefix("#", ["@"])).toBe(false);
  });

  it("offers nothing when the list is empty", () => {
    expect(acceptsPrefix("#", [])).toBe(false);
    expect(acceptsPrefix("@", [])).toBe(false);
  });
});

describe("matchNames (B87)", () => {
  it("filtre sur une sous-chaine, sans tenir compte de la casse", () => {
    expect(matchNames(["Villa", "Projet Maison", "villa 2"], "vil")).toEqual([
      "Villa",
      "villa 2",
    ]);
    expect(matchNames(["Villa", "Projet Maison"], "")).toEqual(["Villa", "Projet Maison"]);
  });

  it("ne propose jamais un nom qui contient un guillemet", () => {
    // Le syntaxe du quick-add n'a pas d'echappement : #"Client "Est"" etait
    // relu comme #"Client " et n'attachait rien.
    expect(matchNames(['Client "Est"', "Client Nord"], "client")).toEqual(["Client Nord"]);
    expect(matchNames(['Client "Est"'], "")).toEqual([]);
  });
});
