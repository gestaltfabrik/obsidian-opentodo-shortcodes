import type { DueDate } from "./types";
import type { SyncStore } from "./sync";
import { todayStr, addDays } from "./dates";
import { WEEKDAY_WORDS, SIMPLE_DATE_KEYWORDS, matchDatePhrase } from "./localized-dates";

// Date keywords are resolved via the shared localized-dates module:
// weekday words from WEEKDAY_WORDS, simple keywords from
// SIMPLE_DATE_KEYWORDS, and multi-word phrases ("dans 3 jours", "ce
// soir"…) via matchDatePhrase over the raw input, since they span
// several space-separated words.

export interface QuickAddResult {
  title: string;
  projectId: string | null;
  labels: string[];
  priority: number | null;
  due: DueDate | null;
  /** Time of day (HH:MM) — applies to the due date. */
  time: string | null;
}

export function parseQuickAdd(input: string, engine: SyncStore): QuickAddResult {
  const result: QuickAddResult = {
    title: "",
    projectId: null,
    labels: [],
    priority: null,
    due: null,
    time: null,
  };

  const parts: string[] = [];
  const today = new Date();
  let rest = input;

  while (rest.length > 0) {
    // Skip whitespace
    const wsMatch = rest.match(/^\s+/);
    if (wsMatch) {
      rest = rest.slice(wsMatch[0].length);
      continue;
    }

    // #"Nom avec espaces" / @"Nom avec espaces" — quoted names handled
    // before date phrases and word tokens.
    const quotedMatch = rest.match(/^([#@])"([^"]*)"/);
    if (quotedMatch) {
      const name = quotedMatch[2];
      rest = rest.slice(quotedMatch[0].length);
      if (quotedMatch[1] === "#") {
        const proj = engine.findProjectByName(name);
        if (proj) {
          result.projectId = proj.id;
          continue;
        }
      } else {
        const label = engine.findLabelByName(name);
        if (label) {
          result.labels.push(label.id);
          continue;
        }
      }
      parts.push(quotedMatch[0]);
      continue;
    }

    // Multi-word date phrases (they span several tokens):
    // "ce soir", "dans 3 jours", "il y a 2 jours", "in 3 days"…
    const phrase = matchDatePhrase(rest);
    if (phrase) {
      const phraseText = rest.slice(0, phrase.length);
      if (!result.due) {
        result.due = { date: phrase.date };
      } else {
        // First date wins; subsequent date phrases stay in the title
        parts.push(phraseText);
      }
      rest = rest.slice(phrase.length);
      continue;
    }

    // Single word token
    const wordMatch = rest.match(/^\S+/);
    if (!wordMatch) break;
    const token = wordMatch[0];
    rest = rest.slice(token.length);

    if (token.startsWith("#") && token.length > 1) {
      const proj = engine.findProjectByName(token.slice(1));
      if (proj) {
        result.projectId = proj.id;
        continue;
      }
    }

    if (token.startsWith("@") && token.length > 1) {
      const label = engine.findLabelByName(token.slice(1));
      if (label) {
        result.labels.push(label.id);
        continue;
      }
    }

    if (/^p[1-4]$/i.test(token)) {
      result.priority = parseInt(token[1]);
      continue;
    }

    // Time of day: 14:00, 9h, 15h30 → applies to the due date.
    // Either ":MM" or "h" with optional minutes ("9h", "9h30"); a bare
    // number ("9") is not a time.
    const hmMatch = token.match(/^(\d{1,2})(?::(\d{2})|h(\d{2})?)(?!\d)$/i);
    if (hmMatch) {
      const hh = parseInt(hmMatch[1]);
      const mm = (hmMatch[2] ?? hmMatch[3]) !== undefined
        ? parseInt(hmMatch[2] ?? hmMatch[3]!)
        : 0;
      if (hh < 24 && mm < 60) {
        result.time = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        continue;
      }
    }

    // DD/MM/YYYY
    const dmyMatch = token.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      if (!result.due) result.due = { date: `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}` };
      continue;
    }

    // YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
      if (!result.due) result.due = { date: token };
      continue;
    }

    const lower = token.toLowerCase();

    // Simple date keywords (aujourd'hui, demain, hier, today, weekdays FR/EN)
    if (lower in SIMPLE_DATE_KEYWORDS) {
      if (!result.due) result.due = { date: SIMPLE_DATE_KEYWORDS[lower]() };
      else parts.push(token);
      continue;
    }
    if (lower in WEEKDAY_WORDS) {
      if (!result.due) {
        const dayIndex = WEEKDAY_WORDS[lower];
        let diff = dayIndex - today.getDay();
        if (diff <= 0) diff += 7;
        result.due = { date: addDays(todayStr(), diff) };
      } else {
        parts.push(token);
      }
      continue;
    }

    parts.push(token);
  }

  result.title = parts.join(" ").replace(/\s+/g, " ").trim();
  if (result.due && result.time) {
    result.due.time = result.time;
  }
  return result;
}
