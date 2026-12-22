import { moment } from "obsidian";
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
  "zh-TW": { strings: zhTWStrings, templates: zhTWTemplates },
};

let loc: Locale = locales.en;

/**
 * Locale key for a moment locale tag ("fr", "pt-BR", "zh-TW"…). Two-letter
 * languages map straight to their strings; Chinese needs its script, and the
 * only Chinese strings we ship are Traditional: zh-TW, zh-HK and zh-Hant get
 * them, Simplified Chinese (zh-CN, zh-Hans, zh-SG) falls back to English
 * rather than being handed the wrong script.
 */
export function localeKey(tag: string): string {
  const full = tag.toLowerCase();
  if (!full.startsWith("zh")) return full.slice(0, 2);
  return /-(hant|tw|hk|mo)/.test(full) ? "zh-TW" : "en";
}

/** Interface language from Obsidian's own locale setting. */
function detectLang(): string {
  return localeKey(moment.locale());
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
