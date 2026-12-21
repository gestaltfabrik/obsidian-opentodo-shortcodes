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

/** Network call used by src/api.ts (never reached in unit tests). */
export const requestUrl = async (): Promise<never> => {
  throw new Error("requestUrl is not available in tests");
};
