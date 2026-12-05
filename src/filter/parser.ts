export type FilterNode =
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
  | { type: "noField"; field: string };

export type CompareOp = "<" | "<=" | "=" | ">=" | ">" | "before" | "after";

export type DateValue =
  | { kind: "relative"; name: string } // today, tomorrow, yesterday, weekday
  | { kind: "absolute"; date: string } // YYYY-MM-DD
  | { kind: "offset"; days: number; direction: "future" | "past" } // N days, N days ago
  | { kind: "period"; name: string }; // this week, last month, etc.

const KEYWORDS = new Set([
  "overdue", "today", "tomorrow", "no date", "no time", "no deadline",
  "no start", "no project", "no labels", "someday", "deferred", "evening",
  "morning", "afternoon", "blocked", "unblocked", "available", "habit",
  "recurring", "subtask", "completed", "open",
]);

const COMPARE_FIELDS = new Set(["due", "created", "deadline", "start", "completed"]);
const COMPARE_OPS = new Set(["<", "<=", "=", ">=", ">", "before", "after"]);

const WEEKDAYS = new Set([
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
]);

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
      throw new ParseError("Expected a name", this.pos + 1);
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
    while (this.pos < this.input.length && !/[&|!()=<>]/.test(this.input[this.pos])) {
      this.pos++;
    }
    const result = this.input.substring(start, this.pos).trim();
    if (!result) {
      throw new ParseError("Expected a name", this.pos + 1);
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
    throw new ParseError("Unterminated quoted name", this.pos + 1);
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
  const stream = new TokenStream(input.trim());
  const node = parseOr(stream);
  if (!stream.atEnd()) {
    throw new ParseError(`Unexpected text at position ${stream.pos + 1}`, stream.pos + 1);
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
  while (s.match("&")) {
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
      throw new ParseError("Expected closing parenthesis", s.pos + 1);
    }
    return node;
  }
  return parseAtom(s);
}

function parseAtom(s: TokenStream): FilterNode {
  s.skipWhitespace();

  // Two-word keywords: "no date", "no time", etc.
  for (const kw of KEYWORDS) {
    if (kw.includes(" ") && s.matchWord(kw)) {
      if (kw.startsWith("no ")) {
        return { type: "noField", field: kw.substring(3) };
      }
      return { type: "keyword", name: kw };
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
        const value = readDateValue(s);
        return { type: "comparison", field, op, value };
      }
      // Not a comparison, restore position
      s.pos = savedPos;
    }
  }

  // Single-word keywords
  for (const kw of KEYWORDS) {
    if (!kw.includes(" ") && s.matchWord(kw)) {
      return { type: "keyword", name: kw };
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
    throw new ParseError(`Invalid energy value: ${val}`, s.pos + 1);
  }

  // section:
  if (s.match("section:")) {
    const name = s.readMultiWordName();
    return { type: "section", name };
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

  throw new ParseError(`Unknown term at position ${s.pos + 1}`, s.pos + 1);
}

function tryReadOp(s: TokenStream): CompareOp | null {
  s.skipWhitespace();
  if (s.match("<=")) return "<=";
  if (s.match(">=")) return ">=";
  if (s.match("<")) return "<";
  if (s.match(">")) return ">";
  if (s.match("=")) return "=";
  if (s.matchWord("before")) return "before";
  if (s.matchWord("after")) return "after";
  return null;
}

function readDateValue(s: TokenStream): DateValue {
  s.skipWhitespace();

  if (s.matchWord("today")) return { kind: "relative", name: "today" };
  if (s.matchWord("tomorrow")) return { kind: "relative", name: "tomorrow" };
  if (s.matchWord("yesterday")) return { kind: "relative", name: "yesterday" };

  // Periods: this/last/next week/month/quarter
  for (const prefix of ["this", "last", "next"]) {
    if (s.matchWord(prefix)) {
      s.skipWhitespace();
      for (const unit of ["week", "month", "quarter"]) {
        if (s.matchWord(unit)) {
          return { kind: "period", name: `${prefix} ${unit}` };
        }
      }
      throw new ParseError(`Expected week, month, or quarter after "${prefix}"`, s.pos + 1);
    }
  }

  // N days / N days ago / N weeks ago / N months ago
  const savedPos = s.pos;
  const numStr = readNumber(s);
  if (numStr !== null) {
    s.skipWhitespace();
    if (s.matchWord("days")) {
      s.skipWhitespace();
      if (s.matchWord("ago")) {
        return { kind: "offset", days: parseInt(numStr), direction: "past" };
      }
      return { kind: "offset", days: parseInt(numStr), direction: "future" };
    }
    // Not a recognized offset, try as date
    s.pos = savedPos;
  }

  // DD/MM/YYYY
  const dmy = s.remaining().match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmy) {
    s.pos += dmy[0].length;
    return { kind: "absolute", date: `${dmy[3]}-${dmy[2]}-${dmy[1]}` };
  }

  // YYYY-MM-DD
  const dateMatch = s.remaining().match(/^(\d{4}-\d{2}-\d{2})/);
  if (dateMatch) {
    s.pos += dateMatch[1].length;
    return { kind: "absolute", date: dateMatch[1] };
  }

  // Weekday names
  for (const day of WEEKDAYS) {
    if (s.matchWord(day)) {
      return { kind: "relative", name: day };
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

  throw new ParseError(`Expected a date value at position ${s.pos + 1}`, s.pos + 1);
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
