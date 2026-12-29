import { isValidIsoWeek } from "./datevalue";
import { matchDatePhrase, matchPeriodWords } from "../localized-dates";
import type { PeriodPrefix, PeriodUnit } from "../localized-dates";
import { DAY_WORDS, DAY_WORD_SPELLINGS, WEEKDAY_WORDS, weekdayName } from "../localized-dates";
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
  | { type: "keyword"; name: KeywordName }
  | { type: "search"; field: "notes" | "both"; text: string }
  | { type: "section"; name: string }
  | { type: "energy"; value: "deep" | "medium" | "low" }
  | { type: "assignee"; value: string }
  | { type: "estimate"; op: CompareOp; minutes: number }
  | { type: "noField"; field: NoFieldName }
  /** `origin: github`, `origin: obsidian`…: the origin's provider or kind. */
  | { type: "origin"; value: string }
  /** `request: new` and the other service desk statuses. */
  | { type: "request"; value: string }
  /** `sector: this week` / `sector: 2026-W44`. */
  | { type: "sector"; value: SectorValue }
  /** `workspace: Home`. */
  | { type: "workspace"; name: string }
  /** `tracked > 1h`, `tracked occurrence <= 30m`. */
  | { type: "tracked"; occurrence: boolean; op: CompareOp; minutes: number }
  /** `cost > 100`, `"Order date" <= friday`, `paid = true`: a custom field. */
  | { type: "customField"; name: string; op: CompareOp; value: CustomValue }
  /** `no client`: a task of a project that defines the field, with no value. */
  | { type: "noCustomField"; name: string };

/** Value of `sector:`: a relative period, or a stored one (2026-W44…). */
export type SectorValue =
  | { kind: "period"; prefix: PeriodPrefix; unit: PeriodUnit }
  | { kind: "raw"; period: string };

/**
 * Right-hand side of a custom field comparison. `kind` is guessed from the
 * literal (`42`, `true`, `today`) to pick the comparison for numeric, checkbox
 * and date fields; `raw` keeps the literal as typed, so a text, link or
 * choice field can still be compared with a value that happens to look like
 * one of those (`when = today` on a choice "Today", `client = 12345`).
 */
export type CustomValue =
  | { kind: "number"; value: number; raw?: string }
  | { kind: "bool"; value: boolean; raw?: string }
  | { kind: "date"; value: DateValue; raw?: string }
  | { kind: "text"; value: string; raw?: string };

export type CompareOp = "<" | "<=" | "=" | ">=" | ">" | "before" | "after";

export type DateValue =
  | { kind: "relative"; name: string } // today, demain, yesterday, weekday…
  | { kind: "absolute"; date: string } // YYYY-MM-DD
  | { kind: "offset"; days: number; direction: "future" | "past" } // N days, dans N jours…
  | { kind: "period"; prefix: PeriodPrefix; unit: PeriodUnit } // this week, cette semaine…
  | { kind: "month"; year: number; month: number } // 2026-12
  | { kind: "week"; year: number; week: number }; // 2026-W49

/**
 * Keyword spellings the parser accepts, by the English semantic name the
 * evaluator switches on: the English spelling(s) first, the French ones
 * after. `KeywordName` is derived from these keys, so a keyword added here
 * without a case in the evaluator fails the build instead of matching nothing
 * in silence.
 */
const KEYWORD_SPELLINGS = {
  overdue: ["overdue", "en retard"],
  today: ["today", "aujourd'hui"],
  tomorrow: ["tomorrow", "demain"],
  someday: ["someday", "un jour", "un de ces jours"],
  deferred: ["deferred", "reporté"],
  evening: ["evening", "soir"],
  morning: ["morning", "matin"],
  afternoon: ["afternoon", "après-midi"],
  blocked: ["blocked", "bloqué"],
  unblocked: ["unblocked", "débloqué"],
  available: ["available", "disponible"],
  assigned: ["assigned", "assigné"],
  unassigned: ["unassigned", "non assigné"],
  habit: ["habit", "habitude"],
  recurring: ["recurring", "récurrent"],
  subtask: ["subtask", "sous-tâche"],
  "has subtasks": ["has subtasks", "avec sous-tâche"],
  completed: ["completed", "terminé"],
  open: ["open", "ouvert"],
  origin: ["origin", "origine"],
  notes: ["notes", "note"],
  energy: ["energy", "énergie"],
  sector: ["sector", "secteur"],
  // No French word: "reporté" is already `deferred` (a start date after today).
  carried: ["carried"],
  billable: ["billable", "facturable"],
  request: ["request", "demande"],
  area: ["area", "domaine"],
  // `tracked` and `tracked occurrence` are read by their own branch in
  // parseAtom (they take an optional duration): the names live here so
  // KeywordName carries them and evalKeyword stays exhaustive, and the
  // branch reads its spellings from this table too (R21).
  tracked: ["tracked", "suivi"],
  "tracked occurrence": ["tracked occurrence"],
} as const satisfies Record<string, readonly string[]>;

export type KeywordName = keyof typeof KEYWORD_SPELLINGS;

/**
 * The `no …` / `sans …` keywords, by the `noField` name they produce, with
 * their English and French spellings. `NoFieldName` is derived from these
 * keys, same contract as `KeywordName`.
 */
const NO_FIELD_SPELLINGS = {
  date: ["no date", "sans date"],
  time: ["no time", "sans heure"],
  deadline: ["no deadline", "sans échéance"],
  start: ["no start"],
  project: ["no project", "sans projet"],
  labels: ["no labels", "sans étiquette"],
  estimate: ["no estimate", "sans estimation"],
  subtasks: ["no subtasks", "sans sous-tâche"],
  origin: ["no origin", "sans origine"],
  notes: ["no notes", "sans note"],
  energy: ["no energy", "sans énergie"],
  sector: ["no sector", "sans secteur"],
  section: ["no section", "sans section"],
} as const satisfies Record<string, readonly string[]>;

export type NoFieldName = keyof typeof NO_FIELD_SPELLINGS;

type KeywordNode =
  | { type: "keyword"; name: KeywordName }
  | { type: "noField"; field: NoFieldName };

/** Every keyword spelling with the node it produces, English and French. */
const KEYWORD_ENTRIES: { spelling: string; node: KeywordNode }[] = [
  ...(Object.keys(KEYWORD_SPELLINGS) as KeywordName[]).flatMap((name) =>
    KEYWORD_SPELLINGS[name].map((spelling) => ({ spelling, node: { type: "keyword" as const, name } })),
  ),
  ...(Object.keys(NO_FIELD_SPELLINGS) as NoFieldName[]).flatMap((field) =>
    NO_FIELD_SPELLINGS[field].map((spelling) => ({ spelling, node: { type: "noField" as const, field } })),
  ),
];

/** Multi-word spellings, longest first so "no deadline" wins over "no date". */
const MULTI_WORD_KEYWORDS = KEYWORD_ENTRIES.filter((e) => e.spelling.includes(" ")).sort(
  (a, b) => b.spelling.length - a.spelling.length,
);

/**
 * The spellings that introduce a `tracked` filter, longest first so that
 * "tracked occurrence" is not eaten by "tracked" alone: read from
 * KEYWORD_SPELLINGS so adding a spelling to the table extends the branch with
 * a duration as well (R21).
 */
const TRACKED_SPELLINGS: { spelling: string; occurrence: boolean }[] = [
  ...KEYWORD_SPELLINGS["tracked occurrence"].map((spelling) => ({ spelling, occurrence: true })),
  ...KEYWORD_SPELLINGS.tracked.map((spelling) => ({ spelling, occurrence: false })),
].sort((a, b) => b.spelling.length - a.spelling.length);

const SINGLE_WORD_KEYWORDS = KEYWORD_ENTRIES.filter((e) => !e.spelling.includes(" "));

const COMPARE_FIELDS = new Set(["due", "created", "deadline", "start", "completed"]);

/**
 * The `no …` spellings of the named fields, as the values a date comparison
 * accepts: derived from NO_FIELD_SPELLINGS, so a spelling added to the table
 * works bare and after `due =` / `deadline =` / `start =` alike (R27).
 */
function noFieldValuesFor(fields: NoFieldName[]): Record<string, NoFieldName> {
  const values: Record<string, NoFieldName> = {};
  for (const field of fields) {
    for (const spelling of NO_FIELD_SPELLINGS[field]) values[spelling] = field;
  }
  return values;
}

/**
 * `due = no date` is how people write the `no date` keyword: for each date
 * field, the "nothing there" spellings it accepts, English and French, mapped
 * to the `noField` the bare keyword produces. `created` and `completed` have
 * no absence to name (a task always has both once it exists).
 */
const NO_FIELD_VALUES: Record<string, Record<string, NoFieldName>> = {
  due: noFieldValuesFor(["date", "time"]),
  deadline: noFieldValuesFor(["deadline"]),
  start: noFieldValuesFor(["start"]),
};

/**
 * `start = someday`: the one value of `start` no date can spell. It reads as
 * the `someday` keyword, which is what the evaluator knows. `start = no start`,
 * the other absence, goes through `noField` above. The spellings are the
 * keyword's own (R27).
 */
const SOMEDAY_VALUES: readonly string[] = KEYWORD_SPELLINGS.someday;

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

  // `tracked`, `tracked occurrence`, with an optional duration comparison:
  // read before the keywords, because `tracked > 1h` starts with the word
  // `tracked` (which bare is the keyword "at least one minute"). The
  // spellings come from TRACKED_SPELLINGS (the keyword table), the position
  // is restored when no comparison follows, so the keyword table still gets
  // the bare word.
  {
    const savedPos = s.pos;
    const head = TRACKED_SPELLINGS.find((e) => s.matchWord(e.spelling));
    if (head) {
      const occurrence = head.occurrence || s.matchWord("occurrence");
      const afterKeyword = s.pos;
      s.skipWhitespace();
      const op = tryReadOp(s);
      if (op) {
        const minutes = readDurationMinutes(s);
        if (minutes !== null) return { type: "tracked", occurrence, op, minutes };
      }
      // No comparison: the bare keyword ("at least one minute of tracked
      // time"). The position stops after the words read, not after the
      // operator that failed.
      s.pos = afterKeyword;
      return { type: "keyword", name: occurrence ? "tracked occurrence" : "tracked" };
    }
    s.pos = savedPos;
  }

  // Two-word keywords: "no date", "sans projet", etc. Longest first so
  // "un de ces jours" wins over "un jour".
  for (const { spelling, node } of MULTI_WORD_KEYWORDS) {
    if (s.matchWord(spelling)) return { ...node };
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

  // `assignee = bob` / `assigned = me`: the assignment filter written as a
  // field. Checked before the keywords: `assigné` and `assigned` are keywords
  // too, and a `=` after them is a comparison. `assignee =` used to answer
  // "Unknown term" for a filter that exists.
  for (const field of ["assignee", "assigned", "assigné"]) {
    const savedPos = s.pos;
    if (s.matchWord(field)) {
      s.skipWhitespace();
      if (tryReadOp(s) === "=") return assignedNode(s.readName().toLowerCase());
      s.pos = savedPos;
    }
  }

  // Single-word keywords (French mapped to English semantics by the table)
  for (const { spelling, node } of SINGLE_WORD_KEYWORDS) {
    if (s.matchWord(spelling)) return { ...node };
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
  if (s.match("energy:") || s.match("énergie:")) {
    const val = s.readName().toLowerCase();
    if (val === "deep" || val === "medium" || val === "low") {
      return { type: "energy", value: val };
    }
    throw new ParseError(tp("invalid-energy")(val), s.pos + 1);
  }

  // origin:value, the origin's provider (github, linear…) or its kind (url,
  // email, obsidian…) when it has no provider.
  if (s.match("origin:") || s.match("origine:")) {
    return { type: "origin", value: s.readName().toLowerCase() };
  }

  // request:status, a service desk request's status.
  if (s.match("request:") || s.match("demande:")) {
    const val = s.readName().toLowerCase();
    if (!REQUEST_STATUSES.includes(val)) {
      throw new ParseError(tp("invalid-request-status")(val), s.pos + 1);
    }
    return { type: "request", value: val };
  }

  // sector: this week / next month / 2026-W44 / 2026-11 / 2026-Q4.
  if (s.match("sector:") || s.match("secteur:")) {
    return sectorNode(s);
  }

  // workspace: Home (a name, quoted when it has a space).
  if (s.match("workspace:") || s.match("espace:")) {
    return { type: "workspace", name: s.readMultiWordName() };
  }

  // section:
  if (s.match("section:")) {
    const name = s.readMultiWordName();
    return { type: "section", name };
  }

  // assignee:any / assignee:none / assignee:<account id or pattern>: the
  // plugin's own spelling, kept so existing blocks keep working.
  if (s.match("assignee:") || s.match("assigné:")) {
    return assignedNode(s.readName().toLowerCase());
  }
  // assigned: me / assigned: <name or email>: the spelling OpenTodo's
  // Filters page documents (`assigned:` with no name is an error).
  if (s.match("assigned:")) {
    return assignedNode(s.readName().toLowerCase());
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

  // `no <name>`: a custom field with no value. The keyword table was tried
  // above (`no date`, `no section`…), so what reaches here names a field.
  const noField = tryReadNoCustomField(s);
  if (noField) return noField;

  // `cost > 100`, `"Order date" <= friday`, `paid = true`: a custom field
  // comparison. Last, so every built-in term wins over a field of the same
  // name; a name that no project defines matches nothing, as in the app.
  const custom = tryReadCustomField(s);
  if (custom) return custom;

  throw new ParseError(tp("unknown-term")(s.pos + 1), s.pos + 1);
}

/** The statuses `request:` accepts (a task's unknown status reads as open). */
export const REQUEST_STATUSES = ["new", "open", "waiting", "resolved", "closed"];

/**
 * `sector:` value: a relative period ("this week", "next month", French
 * words too) or a stored period ("2026-W44", "2026-11", "2026-Q4").
 */
function sectorNode(s: TokenStream): FilterNode {
  s.skipWhitespace();
  const period = matchPeriodWords(s.remaining());
  if (period) {
    if (period.prefix === "last") {
      throw new ParseError(tp("invalid-sector")(s.remaining().slice(0, period.length)), s.pos + 1);
    }
    s.pos += period.length;
    return { type: "sector", value: { kind: "period", prefix: period.prefix, unit: period.unit } };
  }
  const raw = s.remaining().match(/^(\d{4}-(?:W\d{2}|\d{2}|Q[1-4]))(?!\d)/i);
  if (raw) {
    const period = raw[1].toUpperCase();
    // A week or a month that does not exist is refused here, like an
    // impossible month in `due = 2026-13` (B93): let through, it would only
    // compare a string and match nothing in silence (B98).
    if (!sectorPeriodExists(period)) {
      throw new ParseError(tp("invalid-sector")(period), s.pos + 1);
    }
    s.pos += raw[0].length;
    return { type: "sector", value: { kind: "raw", period } };
  }
  const word = s.remaining().split(/[\s&|!()=<>]/)[0] ?? "";
  throw new ParseError(tp("invalid-sector")(word), s.pos + 1);
}

/**
 * Whether a stored period names a real week or month: `2026-11` is a month,
 * `2026-W44` an ISO week that must exist (2025-W53 does not). A quarter
 * (`2026-Q4`) always exists.
 */
function sectorPeriodExists(period: string): boolean {
  const week = period.match(/^(\d{4})-W(\d{2})$/);
  if (week) return isValidIsoWeek(Number(week[1]), Number(week[2]));
  const month = period.match(/^(\d{4})-(\d{2})$/);
  if (month) {
    const m = Number(month[2]);
    return m >= 1 && m <= 12;
  }
  return true;
}

/**
 * `no <name>` for a custom field, consuming nothing when the name is a
 * reserved word or there is none.
 */
function tryReadNoCustomField(s: TokenStream): FilterNode | null {
  const savedPos = s.pos;
  if (!s.matchWord("no") && !s.matchWord("sans")) return null;
  s.skipWhitespace();
  let field: { name: string; quoted: boolean };
  try {
    field = readCustomFieldName(s);
  } catch {
    s.pos = savedPos;
    return null;
  }
  if (!field.quoted && isReservedName(field.name)) {
    s.pos = savedPos;
    return null;
  }
  return { type: "noCustomField", name: field.name };
}

/** `name <cmp> value` for a custom field, consuming nothing on failure. */
function tryReadCustomField(s: TokenStream): FilterNode | null {
  const savedPos = s.pos;
  s.skipWhitespace();
  let field: { name: string; quoted: boolean };
  try {
    field = readCustomFieldName(s);
  } catch {
    s.pos = savedPos;
    return null;
  }
  if (!field.quoted && isReservedName(field.name)) {
    s.pos = savedPos;
    return null;
  }
  s.skipWhitespace();
  const op = tryReadOp(s);
  if (!op) {
    s.pos = savedPos;
    return null;
  }
  const value = readCustomValue(s);
  if (!value) {
    s.pos = savedPos;
    return null;
  }
  return { type: "customField", name: field.name, op, value };
}

/**
 * A custom field name: a bare word, or a quoted name (which may hold spaces
 * and may be a grammar word: `"due" <= tomorrow`).
 */
function readCustomFieldName(s: TokenStream): { name: string; quoted: boolean } {
  s.skipWhitespace();
  const quoted = s.peek() === '"';
  return { name: s.readName(), quoted };
}

/**
 * True when a bare (unquoted) name is a word the grammar already uses: those
 * keep their meaning, so a field of that name is reached only quoted.
 */
function isReservedName(name: string): boolean {
  return RESERVED_WORDS.has(name.toLowerCase());
}

/** Grammar words that a bare custom field name may not be. */
const RESERVED_WORDS = new Set<string>([
  "due", "created", "deadline", "start", "completed", "no", "sans", "priority",
  "estimate", "estimation", "assignee", "assigné", "p1", "p2", "p3", "p4",
  "this", "last", "next", "before", "after", "true", "false",
  ...KEYWORD_ENTRIES.map((e) => e.spelling.toLowerCase()),
  ...Object.keys(NO_FIELD_SPELLINGS).flatMap((k) => NO_FIELD_SPELLINGS[k as NoFieldName]),
]);

/** The value after a custom field comparison, by the field's type. */
function readCustomValue(s: TokenStream): CustomValue | null {
  const savedPos = s.pos;
  s.skipWhitespace();
  if (s.peek() === '"') {
    try {
      const quoted = s.readName();
      return { kind: "text", value: quoted, raw: quoted };
    } catch {
      s.pos = savedPos;
      return null;
    }
  }
  const word = s.remaining().match(/^[^\s"&|!()=<>]+/)?.[0] ?? "";
  const lower = word.toLowerCase();
  if (lower === "true" || lower === "false") {
    s.pos += word.length;
    return { kind: "bool", value: lower === "true", raw: word };
  }
  if (/^-?\d+(\.\d+)?$/.test(word)) {
    s.pos += word.length;
    return { kind: "number", value: Number(word), raw: word };
  }
  // A date (friday, this week, 2026-12-05, 3 days…): readDateValue throws on
  // anything else, and the position goes back for the text reading below.
  const restBefore = s.remaining();
  try {
    const date = readDateValue(s);
    const consumed = restBefore.slice(0, restBefore.length - s.remaining().length).trim();
    return { kind: "date", value: date, raw: consumed };
  } catch {
    s.pos = savedPos;
  }
  const text = s.remaining().match(/^[^\s"&|!()=<>]+/)?.[0] ?? "";
  if (!text) return null;
  s.pos += text.length;
  return { kind: "text", value: text, raw: text };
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

/**
 * `assigned:` value as OpenTodo's Filters page writes it: `me` for the
 * account itself, or a member's name or email (resolved against the members
 * the sync exchange reports). `none` / `any` stay accepted: they are how the
 * plugin always spelled `unassigned` / `assigned`.
 */
function assignedNode(value: string): FilterNode {
  if (value === "me" || value === "moi") return { type: "assignee", value: "me" };
  return assigneeNode(value);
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
function readNoFieldValue(s: TokenStream, field: string): NoFieldName | null {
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

  // Day words (English and French, longest first: "après-demain" before
  // "demain", "day after tomorrow" before "tomorrow"), read from the shared
  // DAY_WORDS table
  for (const spelling of DAY_WORD_SPELLINGS) {
    if (s.matchWord(spelling)) {
      return { kind: "relative", name: DAY_WORDS[spelling].name };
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
    // Kept as an offset from today, not as the date it stood for when the
    // block was read: a filter's AST is reused for days, so `due = dans 3
    // jours` parsed on the 5th still selected the 8th on the 6th instead of
    // the 9th (B81). The resolver reads the offset against today's date.
    if (phrase.days === 0) return { kind: "relative", name: "today" };
    return {
      kind: "offset",
      days: Math.abs(phrase.days),
      direction: phrase.days < 0 ? "past" : "future",
    };
  }

  // Periods: this/last/next week/month/quarter (+ French equivalents). The
  // pair is kept as { prefix, unit }: it used to be joined into a string
  // ("this week") that the date resolver then had to split back.
  const period = matchPeriodWords(s.remaining());
  if (period) {
    s.pos += period.length;
    return { kind: "period", prefix: period.prefix, unit: period.unit };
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

  // Weekday names (English and French), read from the shared WEEKDAY_WORDS
  // table: the filter keeps the English name, the day index resolves later.
  for (const spelling of Object.keys(WEEKDAY_WORDS)) {
    if (s.matchWord(spelling)) {
      return { kind: "relative", name: weekdayName(WEEKDAY_WORDS[spelling]) };
    }
  }

  // YYYY-Www (week)
  const weekMatch = s.remaining().match(/^(\d{4})-W(\d{2})/i);
  if (weekMatch) {
    const year = Number(weekMatch[1]);
    const week = Number(weekMatch[2]);
    // 2025-W53 names no week (2025 has 52 of them): refused here, like an
    // impossible day, instead of being accepted and matching nothing (B93).
    if (!isValidIsoWeek(year, week)) {
      throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    }
    s.pos += weekMatch[0].length;
    return { kind: "week", year, week };
  }

  // YYYY-MM (month)
  const monthMatch = s.remaining().match(/^(\d{4})-(\d{2})(?!\d)/);
  if (monthMatch) {
    const month = Number(monthMatch[2]);
    // 2026-13 and 2026-00 are not months: same reason as above (B93).
    if (month < 1 || month > 12) {
      throw new ParseError(tp("expected-date")(s.pos + 1), s.pos + 1);
    }
    s.pos += monthMatch[0].length;
    return { kind: "month", year: Number(monthMatch[1]), month };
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
