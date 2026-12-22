import { describe, it, expect } from "vitest";
import { localeKey } from "../src/i18n";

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
