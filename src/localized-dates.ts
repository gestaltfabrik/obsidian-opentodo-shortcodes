/**
 * French/English localized date vocabulary, shared by the quickadd parser,
 * the filter parser and the evaluator. The single home of the vocabulary:
 * the day-word and weekday tables below are the only copies, and the filter
 * parser, the quick add and the date resolver all read them.
 *
 * Two layers:
 * 1. Single-word names (today, demain, vendredi…) - static maps.
 * 2. Multi-word phrases ("ce soir", "dans 3 jours", "la semaine
 *    prochaine"…) — regex-based resolvers over a raw text remainder.
 */

import { addDays, localDateStr } from "./dates";

// ─── Day words (today, tomorrow, yesterday, the day after tomorrow) ───

/** English name of a day word: what a filter's DateValue keeps. */
export type DayWordName = "today" | "tomorrow" | "yesterday" | "day after tomorrow";

/**
 * The day-word vocabulary: English name (what a filter keeps), offset in
 * days from today, and every spelling, English first then French. The one
 * table the filter parser, the quick add and the date resolver all read:
 * they used to keep three copies that had already drifted apart.
 */
const DAY_VOCABULARY: Record<DayWordName, { days: number; spellings: readonly string[] }> = {
  "today": { days: 0, spellings: ["today", "aujourd'hui"] },
  "tomorrow": { days: 1, spellings: ["tomorrow", "demain"] },
  "yesterday": { days: -1, spellings: ["yesterday", "hier"] },
  "day after tomorrow": { days: 2, spellings: ["day after tomorrow", "après-demain"] },
};

/** Spelling (English or French, lowercase) → the day word it names. */
export const DAY_WORDS: Record<string, { name: DayWordName; days: number }> = {};
for (const name of Object.keys(DAY_VOCABULARY) as DayWordName[]) {
  const { days, spellings } = DAY_VOCABULARY[name];
  for (const spelling of spellings) DAY_WORDS[spelling] = { name, days };
}

/**
 * Day-word spellings, longest first, so "après-demain" is read before
 * "demain" and "day after tomorrow" before "tomorrow".
 */
export const DAY_WORD_SPELLINGS = Object.keys(DAY_WORDS).sort((a, b) => b.length - a.length);

/** Day offset from today of a filter's day-word name, or null for anything else. */
export function dayWordOffset(name: string): number | null {
  return Object.hasOwn(DAY_VOCABULARY, name) ? DAY_VOCABULARY[name as DayWordName].days : null;
}

// ─── Weekdays ───

/** JS day index (0=Sunday … 6=Saturday) → English weekday name. */
const WEEKDAY_NAMES = [
  "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
];

/** Lowercase weekday name (English or French) → JS day index (0=Sunday … 6=Saturday). */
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
  return Object.hasOwn(WEEKDAY_WORDS, name.toLowerCase())
    ? WEEKDAY_WORDS[name.toLowerCase()]
    : -1;
}

/** English weekday name of a JS day index (0=Sunday … 6=Saturday). */
export function weekdayName(dayIndex: number): string {
  return WEEKDAY_NAMES[dayIndex];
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

// ─── Multi-word phrases (regex over raw text) ───

/**
 * What a multi-word date phrase means: a number of days from today, kept as
 * an offset rather than a date. A filter's AST outlives the day it was parsed
 * on ("dans 3 jours" read on the 5th must mean the 8th, and the 9th on the
 * 6th); the quick add, which creates a task right away, resolves it at once.
 */
export interface DatePhrase {
  /** Days from today (negative for the past, 0 for today). */
  days: number;
  /** Characters consumed in the text given. */
  length: number;
}

/** A resolver for one multi-word date phrase. */
interface PhraseResolver {
  re: RegExp;
  resolve: (m: RegExpMatchArray) => DatePhrase;
}

/**
 * One resolver per multi-word day word ("day after tomorrow"), spelled from
 * DAY_WORDS so the table stays the only place the words are written: any
 * space inside a spelling matches any run of whitespace.
 */
const MULTI_WORD_DAY_RESOLVERS: PhraseResolver[] = DAY_WORD_SPELLINGS.filter((spelling) =>
  spelling.includes(" "),
).map((spelling) => ({
  re: new RegExp(`^${spelling.split(" ").join("\\s+")}(?![\\p{L}\\d])`, "iu"),
  resolve: (m: RegExpMatchArray) => ({ days: DAY_WORDS[spelling].days, length: m[0].length }),
}));

/**
 * Resolvers for localized multi-word date phrases. Each is tested against
 * the remaining raw text; on match, returns the offset it stands for and the
 * number of characters consumed. The day words that span several tokens
 * come first (they are read from DAY_WORDS).
 */
const PHRASE_RESOLVERS: PhraseResolver[] = [
  ...MULTI_WORD_DAY_RESOLVERS,
  {
    // "ce soir" / "this evening" → today
    re: /^(?:ce soir|this evening)(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: 0, length: m[0].length }),
  },
  {
    // "dans N jours" / "in N days"
    re: /^(?:dans|in)\s+(\d+)\s+(?:jours?|days?)(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: parseInt(m[1]), length: m[0].length }),
  },
  {
    // "il y a N jours"
    re: /^(?:il y a)\s+(\d+)\s+jours?(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: -parseInt(m[1]), length: m[0].length }),
  },
  {
    // "N days ago"
    re: /^(\d+)\s+days?\s+ago(?![\p{L}\d])/iu,
    resolve: (m) => ({ days: -parseInt(m[1]), length: m[0].length }),
  },
];

/**
 * Try to match a localized multi-word date phrase at the start of `text`
 * (case-insensitive, accents included). Returns the offset from today it
 * stands for and the consumed length, or null.
 */
export function matchDatePhrase(text: string): DatePhrase | null {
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
      return { days: r.days, length: r.length + leading };
    }
  }
  return null;
}

/** Relative period prefix accepted by the filter ("this week", "last month"…). */
export type PeriodPrefix = "this" | "last" | "next";

/** Unit of a relative period. */
export type PeriodUnit = "week" | "month" | "quarter";

/**
 * Try to parse a localized "this/last/next <unit>" pair at the start of
 * text. Returns the English semantic pair and consumed length, or null.
 */
export function matchPeriodWords(
  text: string,
): { prefix: PeriodPrefix; unit: PeriodUnit; length: number } | null {
  const trimmed = text.replace(/^\s+/, "");
  const leading = text.length - trimmed.length;

  // English: this|last|next week|month|quarter
  let m = trimmed.match(/^(this|last|next)\s+(week|month|quarter)(?![\p{L}\d])/iu);
  if (m) {
    return {
      prefix: m[1].toLowerCase() as PeriodPrefix,
      unit: m[2].toLowerCase() as PeriodUnit,
      length: m[0].length + leading,
    };
  }

  // French: (cette|ce|cet) (semaine|mois|trimestre) → this
  m = trimmed.match(/^(?:cette|ce|cet)\s+(semaine|mois|trimestre)(?![\p{L}\d])/iu);
  if (m) {
    return { prefix: "this", unit: frenchUnit(m[1]), length: m[0].length + leading };
  }

  // French: (la|le) (semaine|mois|trimestre) (dernier|dernière|prochain|prochaine)
  m = trimmed.match(
    /^(?:la|le)\s+(semaine|mois|trimestre)\s+(derni(?:er|ère)|prochain(?:e)?)(?![\p{L}\d])/iu,
  );
  if (m) {
    const prefix = m[2].toLowerCase().startsWith("derni") ? "last" : "next";
    return { prefix, unit: frenchUnit(m[1]), length: m[0].length + leading };
  }

  return null;
}

/**
 * The unit of a French period phrase. The regexes match case-insensitively,
 * so the captured word has to be lowercased here too: "Cette Semaine" used
 * to fall through the "semaine" test and read as a quarter.
 */
function frenchUnit(word: string): PeriodUnit {
  const w = word.toLowerCase();
  return w === "semaine" ? "week" : w === "mois" ? "month" : "quarter";
}
