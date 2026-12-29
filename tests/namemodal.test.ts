import { describe, it, expect } from "vitest";
import { nameProblem } from "../src/namemodal";
import { createCandidate } from "../src/autocomplete";

describe("nameProblem (modales de creation)", () => {
  it("refuse un nom qui porte un guillemet (B102)", () => {
    // Meme regle que l'autocompletion : la syntaxe du quick-add ne sait pas
    // reecrire un nom avec un guillemet (il ouvre la forme citee), donc le
    // projet ou l'etiquette serait inutilisable dans un bloc.
    expect(nameProblem('Projet "urgent"', [])).toBe("quote");
    expect(nameProblem('"', [])).toBe("quote");
    expect(createCandidate('Projet "urgent"', [])).toBeNull();
  });

  it("refuse un doublon exact, sans tenir compte de la casse", () => {
    expect(nameProblem("Work", ["Work", "Perso"])).toBe("duplicate");
    expect(nameProblem("work", ["Work"])).toBe("duplicate");
    // Un nom qui contient le nom existant sans etre identique reste permis.
    expect(nameProblem("Work 2", ["Work"])).toBeNull();
  });

  it("refuse un nom vide, et les espaces seuls", () => {
    expect(nameProblem("", [])).toBe("empty");
    expect(nameProblem("   ", ["Work"])).toBe("empty");
  });

  it("accepte un nom libre, espaces autour compris", () => {
    expect(nameProblem("  Perso  ", ["Work"])).toBeNull();
    // Les espaces autour ne changent pas le doublon.
    expect(nameProblem("  Work ", ["Work"])).toBe("duplicate");
  });
});
