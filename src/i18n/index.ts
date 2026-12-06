import { strings as frStrings, templates as frTemplates } from "./fr";
import { strings as enStrings, templates as enTemplates } from "./en";
import { strings as deStrings, templates as deTemplates } from "./de";
import { strings as esStrings, templates as esTemplates } from "./es";
import { strings as itStrings, templates as itTemplates } from "./it";
import { strings as nlStrings, templates as nlTemplates } from "./nl";
import { strings as plStrings, templates as plTemplates } from "./pl";
import { strings as ptStrings, templates as ptTemplates } from "./pt";
import { strings as trStrings, templates as trTemplates } from "./tr";
import { strings as ruStrings, templates as ruTemplates } from "./ru";
import { strings as roStrings, templates as roTemplates } from "./ro";
import { strings as jaStrings, templates as jaTemplates } from "./ja";
import { strings as zhTWStrings, templates as zhTWTemplates } from "./zh-TW";

type Strings = typeof frStrings;
type Templates = typeof frTemplates;

interface Locale { strings: Strings; templates: Templates }

const locales: Record<string, Locale> = {
  fr: { strings: frStrings, templates: frTemplates },
  en: { strings: enStrings, templates: enTemplates },
  de: { strings: deStrings, templates: deTemplates },
  es: { strings: esStrings, templates: esTemplates },
  it: { strings: itStrings, templates: itTemplates },
  nl: { strings: nlStrings, templates: nlTemplates },
  pl: { strings: plStrings, templates: plTemplates },
  pt: { strings: ptStrings, templates: ptTemplates },
  tr: { strings: trStrings, templates: trTemplates },
  ru: { strings: ruStrings, templates: ruTemplates },
  ro: { strings: roStrings, templates: roTemplates },
  ja: { strings: jaStrings, templates: jaTemplates },
  zh: { strings: zhTWStrings, templates: zhTWTemplates },
};

let loc: Locale = locales.en;

/**
 * Detects the interface language. We only READ Obsidian's own "language"
 * localStorage key (set by the app's language setting) — the plugin never
 * persists anything there, it follows the app language.
 */
function detectLang(): string {
  try {
    const stored = window.localStorage.getItem("language");
    if (stored) return stored.slice(0, 2);
  } catch { /* sandboxed or missing */ }
  return navigator.language.slice(0, 2);
}

export function setLocale() {
  const lang = detectLang();
  loc = locales[lang] ?? locales.en;
}

export function t<K extends keyof Strings>(key: K): Strings[K] {
  return loc.strings[key];
}

export function tf<K extends keyof Templates>(key: K): Templates[K] {
  return loc.templates[key];
}

/** Parse-error message templates (nested group). */
export function tp<K extends keyof Templates["parse-error"]>(
  key: K,
): Templates["parse-error"][K] {
  return loc.templates["parse-error"][key];
}
