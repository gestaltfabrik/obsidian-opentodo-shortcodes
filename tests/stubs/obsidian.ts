/**
 * Minimal runtime stub for the "obsidian" package, aliased in vitest.config.ts.
 * The real package ships types only (obsidian.d.ts, no JS entry), so any
 * runtime import — e.g. `moment` in src/i18n — fails to resolve under Vite.
 */
export const moment = {
  locale: () => "en",
};

/** UI classes imported by modules under test (never instantiated there). */
export class Modal {
  constructor(public app: unknown) {}
}

export class Notice {
  constructor(public message: string) {}
}

/**
 * Base class of the settings tab. Tests only call the pure helpers of
 * src/settings-tab.ts (never instantiate the tab), so a bare class is enough.
 */
export class PluginSettingTab {
  constructor(public app: unknown, public plugin: unknown) {}
}

/**
 * Network call used by src/api.ts. Tests that exercise the API set `respond`
 * to feed it a fake response; everywhere else it refuses, so a module under
 * test cannot reach the network by accident.
 */
export const requestUrlStub: { respond: ((params: unknown) => unknown) | null } = {
  respond: null,
};

export const requestUrl = async (params: unknown): Promise<unknown> => {
  if (!requestUrlStub.respond) throw new Error("requestUrl is not available in tests");
  return requestUrlStub.respond(params);
};
