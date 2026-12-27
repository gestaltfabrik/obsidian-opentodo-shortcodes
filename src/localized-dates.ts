/**
 * French/English localized date vocabulary, shared by the quickadd parser
 * and the filter parser/evaluator.
 *
 * Two layers:
 * 1. Single-word keywords (today, demain, vendredi…) — static maps.
 * 2. Multi-word phrases ("ce soir", "dans 3 jours", "la semaine
 *    prochaine"…) — regex-based resolvers over a raw text remainder.
 */

import { todayStr, addDays, localDateStr } from "./dates";

// ─── Weekdays ───

/** Lowercase weekday name → JS day index (0=Sunday … 6=Saturday). */
export const WEEKDAY_WORDS: Record<string, number> = {
  // English
  "monday": 1, "tuesday": 2, "wednesday": 3, "thursday": 4,
  "friday": 5, "saturday": 6, "sunday": 0,
  // French
  "lundi": 1, "mardi": 2, "mercredi": 3, "jeudi": 4,
  "vendredi": 5, "samedi": 6, "dimanche": 0,
};

/** JS day index (0=Sunday) of a weekday word, or -1 when it is not one. */
export function weekdayIndex(name: string): number {
  return WEEKDAY_WORDS[name.toLowerCase()] ?? -1;
}

/**
 * Date of the next `dayIndex` (0=Sunday … 6=Saturday).
 *
 * `includeToday` is the one difference between the two rules the plugin
 * mirrors from OpenTodo: a filter reading "due = friday" counts today when
 * today is a Friday, while a quick-add "friday" always means the Friday of
 * next week (compare "due = friday" with "Task friday" in the tests).
 */
export function nextWeekdayDate(dayIndex: number, includeToday: boolean): string {
  const now = new Date();
  let diff = dayIndex - now.getDay();
  if (diff < 0) diff += 7;
  if (diff === 0 && !includeToday) diff = 7;
  return addDays(localDateStr(now), diff);
}

// ─── Single-token keywords ───

/** "today"/"aujourd'hui"-style keywords resolvable without extra words. */
export const SIMPLE_DATE_KEYWORDS: Record<string, () => string> = {
  "today": () => todayStr(),
  "aujourd'hui": () => todayStr(),
  "tomorrow": () => addDays(todayStr(), 1),
  "demain": () => addDays(todayStr(), 1),
  "yesterday": () => addDays(todayStr(), -1),
  "hier": () => addDays(todayStr(), -1),
  "après-demain": () => addDays(todayStr(), 2),
};

// ─── Multi-word phrases (regex over raw text) ───

/**
 * Resolvers for localized multi-word date phrases. Each is tested against
 * the remaining raw text; on match, returns the resolved date and the
 * number of characters consumed.
 */
const PHRASE_RESOLVERS: Array<{
  re: RegExp;
  resolve: (m: RegExpMatchArray) => { date: string; length: number };
}> = [
  {
    // "day after tomorrow" → +2 days (multi-word, matched before the
    // single-token loop in quickadd can't see it)
    re: /^day\s+after\s+tomorrow(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), 2), length: m[0].length }),
  },
  {
    // "ce soir" / "this evening" → today
    re: /^(?:ce soir|this evening)(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: todayStr(), length: m[0].length }),
  },
  {
    // "dans N jours" / "in N days"
    re: /^(?:dans|in)\s+(\d+)\s+(?:jours?|days?)(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), parseInt(m[1])), length: m[0].length }),
  },
  {
    // "il y a N jours"
    re: /^(?:il y a)\s+(\d+)\s+jours?(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), -parseInt(m[1])), length: m[0].length }),
  },
  {
    // "N days ago"
    re: /^(\d+)\s+days?\s+ago(?![\p{L}\d])/iu,
    resolve: (m) => ({ date: addDays(todayStr(), -parseInt(m[1])), length: m[0].length }),
  },
];

/**
 * Try to match a localized multi-word date phrase at the start of `text`
 * (case-insensitive, accents included). Returns the resolved date and the
 * consumed length, or null.
 */
export function matchDatePhrase(text: string): { date: string; length: number } | null {
  const trimmed = text.replace(/^\s+/, "");
  // Characters of leading whitespace skipped before the phrase: the consumed
  // length counts them. The subtraction was written the other way round
  // (`trimmed.length - text.length`), so it was always zero or negative and
  // the length came out shorter than the phrase - latent, every caller passes
  // a text already stripped of its leading spaces.
  const leading = text.length - trimmed.length;
  for (const { re, resolve } of PHRASE_RESOLVERS) {
    const m = trimmed.match(re);
    if (m) {
      const r = resolve(m);
      return { date: r.date, length: r.length + leading };
    }
  }
  return null;
}

/**
 * Try to parse a localized "this/last/next <unit>" pair at the start of
 * text. Returns the English semantic pair and consumed length, or null.
 */
export function matchPeriodWords(
  text: string,
): { prefix: "this" | "last" | "next"; unit: "week" | "month" | "quarter"; length: number } | null {
  const trimmed = text.replace(/^\s+/, "");
  const leading = text.length - trimmed.length;

  // English: this|last|next week|month|quarter
  let m = trimmed.match(/^(this|last|next)\s+(week|month|quarter)(?![\p{L}\d])/iu);
  if (m) {
    return {
      prefix: m[1].toLowerCase() as "this" | "last" | "next",
      unit: m[2].toLowerCase() as "week" | "month" | "quarter",
      length: m[0].length + leading,
    };
  }

  // French: (cette|ce|cet) (semaine|mois|trimestre) → this
  m = trimmed.match(/^(?:cette|ce|cet)\s+(semaine|mois|trimestre)(?![\p{L}\d])/iu);
  if (m) {
    const unit = m[1] === "semaine" ? "week" : m[1] === "mois" ? "month" : "quarter";
    return { prefix: "this", unit, length: m[0].length + leading };
  }

  // French: (la|le) (semaine|mois|trimestre) (dernière|dernier|prochaine|prochain)
  m = trimmed.match(/^(?:la|le)\s+(semaine|mois|trimestre)\s+(dernière?|prochaine?)(?![\p{L}\d])/iu);
  if (m) {
    const unit = m[1] === "semaine" ? "week" : m[1] === "mois" ? "month" : "quarter";
    const prefix = m[2].startsWith("derni") ? "last" : "next";
    return { prefix, unit, length: m[0].length + leading };
  }

  return null;
}
