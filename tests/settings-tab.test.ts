import { describe, it, expect } from "vitest";
import {
  tokenCanSync,
  versionLabel,
  clearRefusedCredentials,
  probeIsCurrent,
} from "../src/settings-tab";
import { DEFAULT_SETTINGS, type PluginSettings } from "../src/types";

/**
 * Connection checks of the settings tab (conformité API 1.32, 28/12/2026) :
 * un jeton en lecture seule est refusé dès la connexion, et une version vide
 * n'est plus stockée comme un « v » isolé.
 */
describe("tokenCanSync", () => {
  it("accepts a full, admin or app token", () => {
    expect(tokenCanSync({ auth: { method: "token", scope: "full" } })).toBe(true);
    expect(tokenCanSync({ auth: { method: "token", scope: "admin" } })).toBe(true);
    expect(tokenCanSync({ auth: { method: "token", scope: "app" } })).toBe(true);
  });

  it("refuses a read or agent token: /api/v1/sync answers 403 insufficient_scope", () => {
    expect(tokenCanSync({ auth: { method: "token", scope: "read" } })).toBe(false);
    expect(tokenCanSync({ auth: { method: "token", scope: "agent" } })).toBe(false);
  });

  it("accepts a server that says nothing about scopes", () => {
    // auth is absent before token scopes existed: nothing to refuse on.
    expect(tokenCanSync({})).toBe(true);
    expect(tokenCanSync({ auth: { method: "session" } })).toBe(true);
    expect(tokenCanSync({ auth: null })).toBe(true);
  });
});

describe("versionLabel", () => {
  it("prefixes the version with v, once", () => {
    expect(versionLabel("1.32.0")).toBe("v1.32.0");
    expect(versionLabel("v1.32.0")).toBe("v1.32.0");
    expect(versionLabel("  1.32.0  ")).toBe("v1.32.0");
    expect(versionLabel(1.32)).toBe("v1.32");
  });

  it("stores nothing when the server answers no version", () => {
    // The public /healthz answers no version; it used to be stored as a lone
    // "v" and shown as « OpenTodo v ».
    expect(versionLabel("")).toBeNull();
    expect(versionLabel("   ")).toBeNull();
    expect(versionLabel(undefined)).toBeNull();
    expect(versionLabel(null)).toBeNull();
  });
});

describe("clearRefusedCredentials (B51)", () => {
  it("efface ce que la saisie avait deja enregistre quand le jeton est refuse", () => {
    const settings: PluginSettings = {
      ...DEFAULT_SETTINGS,
      serverUrl: "to2.bocan.me",
      apiToken: "api-opentodo",
      connectedUser: "Andrei",
      connectedVersion: "v1.32.0",
    };
    clearRefusedCredentials(settings);
    expect(settings.serverUrl).toBe("");
    expect(settings.apiToken).toBe("");
    expect(settings.connectedUser).toBeNull();
    expect(settings.connectedVersion).toBeNull();
    // Les autres reglages ne sont pas touches.
    expect(settings.pollInterval).toBe(DEFAULT_SETTINGS.pollInterval);
  });
});

describe("probeIsCurrent (B80)", () => {
  it("accepte la reponse quand les champs sont ceux qui ont ete testes", () => {
    expect(
      probeIsCurrent(
        { serverUrl: "a.example", token: "tok-a" },
        { serverUrl: "a.example", token: "tok-a" },
      ),
    ).toBe(true);
  });

  it("refuse la reponse si un champ a change pendant les deux requetes", () => {
    // L'URL passee a B pendant que le probe de A repondait : le nom et la
    // version de A ne doivent pas etre affiches avec un moteur demarre sur B.
    expect(
      probeIsCurrent(
        { serverUrl: "a.example", token: "tok-a" },
        { serverUrl: "b.example", token: "tok-a" },
      ),
    ).toBe(false);
    expect(
      probeIsCurrent(
        { serverUrl: "a.example", token: "tok-a" },
        { serverUrl: "a.example", token: "tok-b" },
      ),
    ).toBe(false);
  });
});
