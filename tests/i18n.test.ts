import { describe, it, expect } from "vitest";
import { localeKey } from "../src/i18n";
import { strings as frStrings, templates as frTemplates } from "../src/i18n/fr";
import { strings as enStrings, templates as enTemplates } from "../src/i18n/en";
import { strings as deStrings, templates as deTemplates } from "../src/i18n/de";
import { strings as esStrings, templates as esTemplates } from "../src/i18n/es";
import { strings as itStrings, templates as itTemplates } from "../src/i18n/it";
import { strings as nlStrings, templates as nlTemplates } from "../src/i18n/nl";
import { strings as plStrings, templates as plTemplates } from "../src/i18n/pl";
import { strings as ptStrings, templates as ptTemplates } from "../src/i18n/pt";
import { strings as trStrings, templates as trTemplates } from "../src/i18n/tr";
import { strings as ruStrings, templates as ruTemplates } from "../src/i18n/ru";
import { strings as roStrings, templates as roTemplates } from "../src/i18n/ro";
import { strings as jaStrings, templates as jaTemplates } from "../src/i18n/ja";
import { strings as zhTWStrings, templates as zhTWTemplates } from "../src/i18n/zh-TW";

const locales = {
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
} as const;

describe("localeKey", () => {
  it("maps a plain two-letter language tag", () => {
    expect(localeKey("fr")).toBe("fr");
    expect(localeKey("ja")).toBe("ja");
  });

  it("drops the region for the languages we ship one variant of", () => {
    expect(localeKey("pt-BR")).toBe("pt");
    expect(localeKey("en-GB")).toBe("en");
    expect(localeKey("fr-CA")).toBe("fr");
  });

  it("gives Traditional Chinese strings to Traditional locales", () => {
    expect(localeKey("zh-TW")).toBe("zh-TW");
    expect(localeKey("zh-HK")).toBe("zh-TW");
    expect(localeKey("zh-Hant")).toBe("zh-TW");
  });

  it("falls back to English for Simplified Chinese, not to the wrong script", () => {
    expect(localeKey("zh-CN")).toBe("en");
    expect(localeKey("zh-Hans")).toBe("en");
    expect(localeKey("zh-SG")).toBe("en");
    expect(localeKey("zh")).toBe("en");
  });
});

describe("locale parity", () => {
  const referenceStrings = Object.keys(locales.fr.strings).sort();
  const referenceTemplates = Object.keys(locales.fr.templates).sort();
  const referenceParseErrors = Object.keys(locales.fr.templates["parse-error"]).sort();

  it("ships the same string keys in every language", () => {
    for (const [lang, locale] of Object.entries(locales)) {
      expect(Object.keys(locale.strings).sort(), lang).toEqual(referenceStrings);
    }
  });

  it("ships the same template keys in every language", () => {
    for (const [lang, locale] of Object.entries(locales)) {
      expect(Object.keys(locale.templates).sort(), lang).toEqual(referenceTemplates);
    }
  });

  it("ships the same parse-error keys in every language", () => {
    for (const [lang, locale] of Object.entries(locales)) {
      expect(Object.keys(locale.templates["parse-error"]).sort(), lang).toEqual(
        referenceParseErrors,
      );
    }
  });
});
