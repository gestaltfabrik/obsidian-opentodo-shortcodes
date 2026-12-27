import { matchDatePhrase, matchPeriodWords } from "../localized-dates";
import { tp } from "../i18n";
import { isValidDateStr } from "../dates";

export type FilterNode =
  | { type: "all" }
  | { type: "and"; left: FilterNode; right: FilterNode }
  | { type: "or"; left: FilterNode; right: FilterNode }
  | { type: "not"; child: FilterNode }
  | { type: "project"; name: string; recursive: boolean }
  | { type: "label"; name: string }
  | { type: "priority"; value: number }
  | { type: "comparison"; field: string; op: CompareOp; value: DateValue }
  | { type: "keyword"; name: string }
  | { type: "search"; field: "title" | "notes" | "both"; text: string }
  | { type: "section"; name: string }
  | { type: "energy"; value: "deep" | "medium" | "low" }
  | { type: "assignee"; value: string }
  | { type: "estimate"; op: CompareOp; minutes: number }
  | { type: "noField"; field: string };

export type CompareOp = "<" | "<=" | "=" | ">=" | ">" | "before" | "after";

export type DateValue =
  | { kind: "relative"; name: string } // today, demain, yesterday, weekday…
  | { kind: "absolute"; date: string } // YYYY-MM-DD
  | { kind: "offset"; days: number; direction: "future" | "past" } // N days, dans N jours…
  | { kind: "period"; name: string }; // this week, cette semaine, etc.

const KEYWORDS = new Set([
  // English
  "overdue", "today", "tomorrow", "no date", "no time", "no deadline",
  "no start", "no project", "no labels", "no estimate", "no subtasks",
  "someday", "deferred", "evening",
  "morning", "afternoon", "blocked", "unblocked", "available", "habit",
  "recurring", "subtask", "has subtasks", "completed", "open",
  // French
  "en retard", "aujourd'hui", "demain", "sans date", "sans heure",
  "sans échéance", "un jour", "sans projet", "sans étiquette",
  "sans estimation", "sans sous-tâche", "avec sous-tâche",
  "un de ces jours", "reporté", "soir", "matin", "après-midi",
  "bloqué", "débloqué", "disponible", "habitude", "récurrent",
  "sous-tâche", "terminé", "ouvert",
]);

/** French keyword → English semantic keyword used by the evaluator. */
const KEYWORD_ALIASES: Record<string, string> = {
  "en retard": "overdue",
  "aujourd'hui": "today",
  "demain": "tomorrow",
  "sans date": "date", // noField below
  "sans heure": "time",
  "sans échéance": "deadline",
  "un jour": "someday",
  "sans projet": "project",
  "sans étiquette": "labels",
  "sans estimation": "estimate",
  "sans sous-tâche": "subtasks",
  "avec sous-tâche": "has subtasks",
  "un de ces jours": "someday",
  "reporté": "deferred",
  "soir": "evening",
  "matin": "morning",
  "après-midi": "afternoon",
  "bloqué": "blocked",
  "débloqué": "unblocked",
  "disponible": "available",
  "habitude": "habit",
  "récurrent": "recurring",
  "sous-tâche": "subtask",
  "terminé": "completed",
  "ouvert": "open",
};

const COMPARE_FIELDS = new Set(["due", "created", "deadline", "start", "completed"]);

/**
 * `due = no date` is how people write the `no date` keyword: for each date
 * field, the "nothing there" spellings it accepts, English and French, mapped
 * to the `noField` the bare keyword produces. `created` and `completed` have
 * no absence to name (a task always has both once it exists).
 */
const NO_FIELD_VALUES: Record<string, Record<string, string>> = {
  due: { "no date": "date", "no time": "time", "sans date": "date", "sans heure": "time" },
  deadline: { "no deadline": "deadline", "sans échéance": "deadline" },
  start: { "no start": "start" },
};

/**
 * `start = someday`: the one value of `start` no date can spell. It reads as
 * the `someday` keyword, which is what the evaluator knows. `start = no start`,
 * the other absence, goes through `noField` above.
 */
const SOMEDAY_VALUES = ["un de ces jours", "someday", "un jour"];

const WEEKDAYS = new Set([
  // English
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  // French
  "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche",
]);

/** French date keyword → English semantic used by the evaluator. */
const DATE_WORD_ALIASES: Record<string, string> = {
  "aujourd'hui": "today",
  "demain": "tomorrow",
  "hier": "yesterday",
  "après-demain": "day after tomorrow",
  "lundi": "monday", "mardi": "tuesday", "mercredi": "wednesday",
  "jeudi": "thursday", "vendredi": "friday", "samedi": "saturday",
  "dimanche": "sunday",
};

class ParseError extends Error {
  constructor(
    message: string,
    public position: number,
  ) {
    super(message);
    this.name = "ParseError";
  }
}

class TokenStream {
  pos = 0;

  constructor(private input: string) {}

  skipWhitespace() {
    while (this.pos < this.input.length && /\s/.test(this.input[this.pos])) {
      this.pos++;
    }
  }

  peek(): string | undefined {
    this.skipWhitespace();
    return this.input[this.pos];
  }

  match(s: string): boolean {
    this.skipWhitespace();
    if (this.input.substring(this.pos, this.pos + s.length).toLowerCase() === s.toLowerCase()) {
      this.pos += s.length;
      return true;
    }
    return false;
  }

  matchWord(word: string): boolean {
    this.skipWhitespace();
    const remaining = this.input.substring(this.pos).toLowerCase();
    if (remaining.startsWith(word.toLowerCase())) {
      const nextChar = this.input[this.pos + word.length];
      if (!nextChar || /[\s&|!()=<>]/.test(nextChar)) {
        this.pos += word.length;
        return true;
      }
    }
    return false;
  }

  readName(): string {
    this.skipWhitespace();
    if (this.pos < this.input.length && this.input[this.pos] === '"') {
      return this.readQuotedName();
    }
    const start = this.pos;
    while (this.pos < this.input.length && !/[\s"&|!()=<>]/.test(this.input[this.pos])) {
      this.pos++;
    }
    if (this.pos === start) {
      throw new ParseError(tp("expected-name"), this.pos + 1);
    }
    return this.input.substring(start, this.pos);
  }

  /**
   * Reads a name that may contain spaces (for `section:…`, `search:…`),
   * up to a term boundary (&, |, !, parens, comparison chars) or end of
   * input. Quoted names are still supported.
   */
  readMultiWordName(): string {
    this.skipWhitespace();
    if (this.pos < this.input.length && this.input[this.pos] === '"') {
      return this.readQuotedName();
    }
    const start = this.pos;
    while (
      this.pos < this.input.length &&
      !/[&|!()=<>]/.test(this.input[this.pos]) &&
      this.input[this.pos] !== "\n" &&
      this.input[this.pos] !== "\r"
    ) {
      this.pos++;
    }
    const result = this.input.substring(start, this.pos).trim();
    if (!result) {
      throw new ParseError(tp("expected-name"), this.pos + 1);
    }
    return result;
  }

  private readQuotedName(): string {
    this.pos++; // skip opening quote
    let result = "";
    while (this.pos < this.input.length) {
      const ch = this.input[this.pos];
      if (ch === "\\") {
        this.pos++;
        if (this.pos < this.input.length) {
          result += this.input[this.pos];
          this.pos++;
        }
      } else if (ch === '"') {
        this.pos++;
        return result;
      } else {
        result += ch;
        this.pos++;
      }
    }
    throw new ParseError(tp("unterminated-quote"), this.pos + 1);
  }

  /**
   * Whether what follows the current position continues the conjunction
   * (`and`), and consumes the separator. Two ways: an explicit `&`, or a
   * line break between two terms: the block's filter can be laid out one
   * condition per line, the way the block options already are. A line that
   * starts with `|` (or a closing paren, or nothing) is left to the caller,
   * so `a\n| b` keeps being an OR.
   */
  termBoundaryAnd(): boolean {
    let crossedLine = false;
    while (this.pos < this.input.length && /\s/.test(this.input[this.pos])) {
      if (this.input[this.pos] === "\n" || this.input[this.pos] === "\r") crossedLine = true;
      this.pos++;
    }
    if (this.input[this.pos] === "&") {
      this.pos++;
      return true;
    }
    const next = this.input[this.pos];
    return crossedLine && next !== undefined && next !== "|" && next !== ")";
  }

  atEnd(): boolean {
    this.skipWhitespace();
    return this.pos >= this.input.length;
  }

  remaining(): string {
    return this.input.substring(this.pos);
  }
}

export function parseFilter(input: string): FilterNode {
  const trimmed = input.trim();
  // An empty filter matches everything: a block that only carries options
  // (`sort: due`, `noinput`…) and the empty code the block builder produces
  // when no condition is picked both mean "the open tasks". The visibility
  // rules (deleted, completed, archived project) still apply, in the
  // evaluator.
  if (trimmed === "") return { type: "all" };
  const stream = new TokenStream(trimmed);
  const node = parseOr(stream);
  if (!stream.atEnd()) {
    throw new ParseError(tp("unexpected-text")(stream.pos + 1), stream.pos + 1);
  }
  return node;
}

function parseOr(s: TokenStream): FilterNode {
  let left = parseAnd(s);
  while (s.match("|")) {
    const right = parseAnd(s);
    left = { type: "or", left, right };
  }
  return left;
}

function parseAnd(s: TokenStream): FilterNode {
  let left = parseUnary(s);
  while (s.termBoundaryAnd()) {
    const right = parseUnary(s);
    left = { type: "and", left, right };
  }
  return left;
}

function parseUnary(s: TokenStream): FilterNode {
  if (s.match("!")) {
    const child = parseUnary(s);
    return { type: "not", child };
  }
  if (s.match("(")) {
    const node = parseOr(s);
    if (!s.match(")")) {
      throw new ParseError(tp("expected-closing-paren"), s.pos + 1);
    }
    return node;
  }
  return parseAtom(s);
}

function parseAtom(s: TokenStream): FilterNode {
  s.skipWhitespace();

  // Two-word keywords: "no date", "sans projet", etc. Longest first so
  // "un de ces jours" wins over "un jour".
  const multiWordKeywords = [...KEYWORDS]
    .filter((kw) => kw.includes(" "))
    .sort((a, b) => b.length - a.length);
  for (const kw of multiWordKeywords) {
    if (s.matchWord(kw)) {
      const english = KEYWORD_ALIASES[kw] ?? kw;
      if (kw.startsWith("no ") || kw.startsWith("sans ")) {
        // Strip the prefix: "no date" → "date", "sans étiquette" → "labels"
        const field = kw.startsWith("no ") ? kw.substring(3) : english;
        return { type: "noField", field };
      }
      return { type: "keyword", name: english };
    }
  }

  // Date field comparisons (due, created, deadline, start, completed).
  // Checked BEFORE single-word keywords: "completed" is both a keyword and
  // a comparable field — "completed = today" must parse as a comparison,
  // while bare "completed" still falls through to the keyword below.
  for (const field of COMPARE_FIELDS) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op) {
        // `due = no date`: the same as the bare `no date` keyword (the block
        // builder emits the keyword, but this is what people type).
        const noField = op === "=" ? readNoFieldValue(s, field) : null;
        if (noField) return { type: "noField", field: noField };
        if (op === "=" && field === "start" && matchSomedayValue(s)) {
          return { type: "keyword", name: "someday" };
        }
        const value = readDateValue(s);
        return { type: "comparison", field, op, value };
      }
      // Not a comparison, restore position
      s.pos = savedPos;
    }
  }

  // `priority = p2` (or `priority = 2`): the priority keyword written as a
  // field. Only equality: the priorities are four named levels, not a scale.
  {
    const savedPos = s.pos;
    if (s.matchWord("priority")) {
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op === "=") {
        const value = readPriorityValue(s);
        if (value !== null) return { type: "priority", value };
      } else if (op) {
        // `priority > p2`: the four levels are named, there is no scale to
        // compare. Said plainly - it used to fall through to "Unknown term".
        throw new ParseError(tp("invalid-comparison")("priority"), savedPos + 1);
      }
      s.pos = savedPos;
    }
  }

  // Single-word keywords (French mapped to English semantics)
  const singleWordKeywords = [...KEYWORDS].filter((kw) => !kw.includes(" "));
  for (const kw of singleWordKeywords) {
    if (s.matchWord(kw)) {
      return { type: "keyword", name: KEYWORD_ALIASES[kw] ?? kw };
    }
  }

  // search: / notes: — match() not matchWord(): the text follows the
  // colon immediately ("search:invoice"), so no word boundary is required
  // after the prefix. The text itself may contain spaces.
  if (s.match("search:")) {
    const text = s.readMultiWordName();
    return { type: "search", field: "both", text };
  }
  if (s.match("notes:")) {
    const text = s.readMultiWordName();
    return { type: "search", field: "notes", text };
  }

  // energy:
  if (s.match("energy:")) {
    const val = s.readName().toLowerCase();
    if (val === "deep" || val === "medium" || val === "low") {
      return { type: "energy", value: val };
    }
    throw new ParseError(tp("invalid-energy")(val), s.pos + 1);
  }

  // section:
  if (s.match("section:")) {
    const name = s.readMultiWordName();
    return { type: "section", name };
  }

  // assignee:any / assignee:none / assignee:<account id or pattern>
  if (s.match("assignee:") || s.match("assigné:")) {
    return assigneeNode(s.readName().toLowerCase());
  }
  // The same written as a field: `assignee = bob`. It used to answer
  // "Unknown term" for a filter that exists.
  for (const field of ["assignee", "assigné"]) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      if (tryReadOp(s) === "=") return assigneeNode(s.readName().toLowerCase());
      s.pos = savedPos;
    }
  }

  // estimate:30 / estimate > 30 / estimation <= 2h (minutes; m/min/h suffixes)
  const estimateStart = s.pos;
  if (s.match("estimate:") || s.match("estimation:")) {
    const minutes = readDurationMinutes(s);
    if (minutes !== null) return { type: "estimate", op: "=", minutes };
    s.pos = estimateStart; // not a duration — fall through to the generic error
  }
  for (const field of ["estimate", "estimation"]) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op) {
        const minutes = readDurationMinutes(s);
        if (minutes !== null) return { type: "estimate", op, minutes };
      }
      s.pos = savedPos;
    }
  }

  // ## project (recursive)
  if (s.match("##")) {
    const name = s.readName();
    return { type: "project", name, recursive: true };
  }

  // # project
  if (s.match("#")) {
    const name = s.readName();
    return { type: "project", name, recursive: false };
  }

  // @ label
  if (s.match("@")) {
    const name = s.readName();
    return { type: "label", name };
  }

  // p1-p4
  for (let i = 1; i <= 4; i++) {
    if (s.matchWord(`p${i}`)) {
      return { type: "priority", value: i };
    }
  }

  throw new ParseError(tp("unknown-term")(s.pos + 1), s.pos + 1);
}

/** `assignee:` / `assignee =` value: none, any, or an account id or pattern. */
function assigneeNode(value: string): FilterNode {
  if (value === "none" || value === "aucun" || value === "personne") {
    return { type: "assignee", value: "none" };
  }
  if (value === "any" || value === "anyone" || value === "quelqu'un") {
    return { type: "assignee", value: "any" };
  }
  return { type: "assignee", value };
}

function tryReadOp(s: TokenStream): CompareOp | null {
  s.skipWhitespace();
  if (s.match("<=")) return "<=";
  if (s.match(">=")) return ">=";
  if (s.match("<")) return "<";
  if (s.match(">")) return ">";
  if (s.match("=")) {
    // `due == today`: the doubled equals is read as one. It used to leave
    // "= today" to the value reader, which answered "Expected a date value at
    // position 6" for a filter that was nearly right.
    s.match("=");
    return "=";
  }
  if (s.matchWord("before")) return "before";
  if (s.matchWord("after")) return "after";
  return null;
}

/**
 * The `noField` a comparison value names ("no date" → "date"), or null without
 * consuming anything: `due = no date` must read like the bare keyword while
 * `due = today` keeps its own path.
 */
function readNoFieldValue(s: TokenStream, field: string): string | null {
  const spellings = NO_FIELD_VALUES[field];
  if (!spellings) return null;
  const longestFirst = Object.keys(spellings).sort((a, b) => b.length - a.length);
  for (const text of longestFirst) {
    const savedPos = s.pos;
    if (s.matchWord(text)) return spellings[text];
    s.pos = savedPos;
  }
  return null;
}

/** `someday` after `start =`, consuming nothing when it does not match. */
function matchSomedayValue(s: TokenStream): boolean {
  for (const text of SOMEDAY_VALUES) {
    const savedPos = s.pos;
    if (s.matchWord(text)) return true;
    s.pos = savedPos;
  }
  return false;
}

/** `p2` or a bare `2` after `priority =`: 1 to 4, or null consuming nothing. */
function readPriorityValue(s: TokenStream): number | null {
  const savedPos = s.pos;
  const digits = readNumber(s);
  if (digits !== null) {
    const value = parseInt(digits, 10);
    if (value >= 1 && value <= 4) return value;
    s.pos = savedPos;
    return null;
  }
  for (let i = 1; i <= 4; i++) {
    if (s.matchWord(`p${i}`)) return i;
  }
  return null;
}

function readDateValue(s: TokenStream): DateValue {
  s.skipWhitespace();

  // Simple keywords (English and French, longest first: "après-demain"
  // before "demain", "un de ces jours" before "un jour")
  const simpleKeywords = [
    "today", "tomorrow", "yesterday", "day after tomorrow",
    "aujourd'hui", "demain", "hier", "après-demain",
  ].sort((a, b) => b.length - a.length);
  for (const kw of simpleKeywords) {
    if (s.matchWord(kw)) {
      const english = DATE_WORD_ALIASES[kw] ?? kw;
      if (english === "day after tomorrow") {
        return { kind: "offset", days: 2, direction: "future" };
      }
      return { kind: "relative", name: english };
    }
  }

  // N days / N days ago / N jours (numbers-first form) — tried BEFORE
  // multi-word phrases so "7 days ago" keeps its canonical offset form
  const savedPos = s.pos;
  const numStr = readNumber(s);
  if (numStr !== null) {
    s.skipWhitespace();
    if (s.matchWord("days") || s.matchWord("jours")) {
      s.skipWhitespace();
      if (s.matchWord("ago")) {
        return { kind: "offset", days: parseInt(numStr), direction: "past" };
      }
      return { kind: "offset", days: parseInt(numStr), direction: "future" };
    }
    // Not a recognized offset, try as date
    s.pos = savedPos;
  }

  // Localized multi-word phrases: "ce soir", "dans N jours",
  // "il y a N jours"…
  const phrase = matchDatePhrase(s.remaining());
  if (phrase) {
    s.pos += phrase.length;
    // resolved to an absolute date
    return { kind: "absolute", date: phrase.date };
  }

  // Periods: this/last/next week/month/quarter (+ French equivalents)
  const period = matchPeriodWords(s.remaining());
  if (period) {
    s.pos += period.length;
    return { kind: "period", name: `${period.prefix} ${period.unit}` };
  }

  // DD/MM/YYYY
  const dmy = s.remaining().match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmy) {
    const date = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    // 31/02/2026 is not a day: taken as it came, it compared as a string (so
    // `due < 31/02/2026` matched everything before March) and equalled nothing.
    if (!isValidDateStr(date)) throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    s.pos += dmy[0].length;
    return { kind: "absolute", date };
  }

  // YYYY-MM-DD
  const dateMatch = s.remaining().match(/^(\d{4}-\d{2}-\d{2})/);
  if (dateMatch) {
    // Thrown here, not skipped: let through, "2026-02-31" would be read as the
    // month period 2026-02 by the branch below.
    if (!isValidDateStr(dateMatch[1])) {
      throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    }
    s.pos += dateMatch[1].length;
    return { kind: "absolute", date: dateMatch[1] };
  }

  // Weekday names (English and French)
  for (const day of WEEKDAYS) {
    if (s.matchWord(day)) {
      return { kind: "relative", name: DATE_WORD_ALIASES[day] ?? day };
    }
  }

  // YYYY-Www (week)
  const weekMatch = s.remaining().match(/^(\d{4}-W\d{2})/i);
  if (weekMatch) {
    s.pos += weekMatch[1].length;
    return { kind: "period", name: weekMatch[1] };
  }

  // YYYY-MM (month)
  const monthMatch = s.remaining().match(/^(\d{4}-\d{2})(?!\d)/);
  if (monthMatch) {
    s.pos += monthMatch[1].length;
    return { kind: "period", name: monthMatch[1] };
  }

  throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
}

/**
 * Duration in minutes: "30" (minutes), "30m", "2h", "1 hour".
 * The unit must end on a term boundary, so "30x" is not read as 30 minutes.
 */
function readDurationMinutes(s: TokenStream): number | null {
  s.skipWhitespace();
  const match = s
    .remaining()
    .match(/^(\d+)\s*(minutes?|mins?|m|heures?|hours?|hrs?|h)?(?=$|[\s&|!()=<>:])/i);
  if (!match) return null;
  s.pos += match[0].length;
  const n = parseInt(match[1], 10);
  const unit = (match[2] ?? "").toLowerCase();
  return unit.startsWith("h") ? n * 60 : n;
}

function readNumber(s: TokenStream): string | null {
  s.skipWhitespace();
  const match = s.remaining().match(/^(\d+)/);
  if (match) {
    s.pos += match[1].length;
    return match[1];
  }
  return null;
}
