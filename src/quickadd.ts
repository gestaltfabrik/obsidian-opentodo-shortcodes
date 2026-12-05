import type { DueDate } from "./types";
import type { SyncEngine } from "./sync";

const DATE_KEYWORDS: Record<string, (today: Date) => string> = {
  "aujourd'hui": (d) => fmt(d),
  "today": (d) => fmt(d),
  "demain": (d) => fmt(addD(d, 1)),
  "tomorrow": (d) => fmt(addD(d, 1)),
  "après-demain": (d) => fmt(addD(d, 2)),
  "lundi": (d) => fmt(nextWeekday(d, 1)),
  "mardi": (d) => fmt(nextWeekday(d, 2)),
  "mercredi": (d) => fmt(nextWeekday(d, 3)),
  "jeudi": (d) => fmt(nextWeekday(d, 4)),
  "vendredi": (d) => fmt(nextWeekday(d, 5)),
  "samedi": (d) => fmt(nextWeekday(d, 6)),
  "dimanche": (d) => fmt(nextWeekday(d, 0)),
  "monday": (d) => fmt(nextWeekday(d, 1)),
  "tuesday": (d) => fmt(nextWeekday(d, 2)),
  "wednesday": (d) => fmt(nextWeekday(d, 3)),
  "thursday": (d) => fmt(nextWeekday(d, 4)),
  "friday": (d) => fmt(nextWeekday(d, 5)),
  "saturday": (d) => fmt(nextWeekday(d, 6)),
  "sunday": (d) => fmt(nextWeekday(d, 0)),
};

export interface QuickAddResult {
  title: string;
  projectId: string | null;
  labels: string[];
  priority: number | null;
  due: DueDate | null;
}

export function parseQuickAdd(input: string, engine: SyncEngine): QuickAddResult {
  const result: QuickAddResult = {
    title: "",
    projectId: null,
    labels: [],
    priority: null,
    due: null,
  };

  const parts: string[] = [];
  const tokens = tokenize(input);
  const today = new Date();

  for (const token of tokens) {
    if (token.startsWith("#")) {
      const name = token.slice(1);
      if (name) {
        const proj = engine.findProjectByName(name);
        if (proj) {
          result.projectId = proj.id;
          continue;
        }
      }
    }

    if (token.startsWith("@")) {
      const name = token.slice(1);
      if (name) {
        const label = engine.findLabelByName(name);
        if (label) {
          result.labels.push(label.id);
          continue;
        }
      }
    }


    if (/^p[1-3]$/i.test(token)) {
      result.priority = parseInt(token[1]);
      continue;
    }

    // DD/MM/YYYY
    const dmyMatch = token.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      result.due = { date: `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}` };
      continue;
    }

    // YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
      result.due = { date: token };
      continue;
    }

    const lower = token.toLowerCase();
    if (lower in DATE_KEYWORDS) {
      result.due = { date: DATE_KEYWORDS[lower](today) };
      continue;
    }

    parts.push(token);
  }

  result.title = parts.join(" ").trim();
  return result;
}

function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let i = 0;

  while (i < input.length) {
    while (i < input.length && input[i] === " ") i++;
    if (i >= input.length) break;

    // #"Nom avec espaces" ou @"Nom avec espaces"
    if ((input[i] === "#" || input[i] === "@") && i + 1 < input.length && input[i + 1] === '"') {
      const prefix = input[i];
      i += 2;
      let name = "";
      while (i < input.length && input[i] !== '"') {
        name += input[i];
        i++;
      }
      if (i < input.length) i++;
      tokens.push(prefix + name);
    } else if (input[i] === '"') {
      i++;
      let word = "";
      while (i < input.length && input[i] !== '"') {
        word += input[i];
        i++;
      }
      if (i < input.length) i++;
      tokens.push(word);
    } else {
      let word = "";
      while (i < input.length && input[i] !== " ") {
        word += input[i];
        i++;
      }
      tokens.push(word);
    }
  }

  return tokens;
}

function fmt(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addD(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function nextWeekday(from: Date, day: number): Date {
  const current = from.getDay();
  let diff = day - current;
  if (diff <= 0) diff += 7;
  return addD(from, diff);
}
