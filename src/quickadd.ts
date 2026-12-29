import type { DueDate, Task } from "./types";
import type { SyncStore } from "./sync";
import { todayStr, addDays, dueEquals, isValidDateStr } from "./dates";
import { DAY_WORDS, WEEKDAY_WORDS, matchDatePhrase, nextWeekdayDate } from "./localized-dates";

// Date keywords are resolved via the shared localized-dates module:
// day words from DAY_WORDS, weekday words from WEEKDAY_WORDS, and multi-word
// phrases ("dans 3 jours", "ce soir", "day after tomorrow"…) via
// matchDatePhrase over the raw input, since they span several space-separated
// words.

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
  let rest = input;

  // The same @label typed twice is attached once: the server would store the
  // duplicate id in the task's labels (the inline edit patch dedupes against
  // the task's own labels, not inside the parsed result).
  const addLabel = (id: string) => {
    if (!result.labels.includes(id)) result.labels.push(id);
  };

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
          addLabel(label.id);
          continue;
        }
      }
      parts.push(quotedMatch[0]);
      continue;
    }

    // Multi-word date phrases (they span several tokens):
    // "ce soir", "dans 3 jours", "il y a 2 jours", "in 3 days"…
    // They come back as an offset from today: the task is created now, so
    // this is where it becomes a date.
    const phrase = matchDatePhrase(rest);
    if (phrase) {
      const phraseText = rest.slice(0, phrase.length);
      if (!result.due) {
        result.due = { date: addDays(todayStr(), phrase.days) };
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
        addLabel(label.id);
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
      const mmStr = hmMatch[2] ?? hmMatch[3];
      const mm = mmStr !== undefined ? parseInt(mmStr) : 0;
      if (hh < 24 && mm < 60) {
        // First time wins; a second one stays in the title, like a second
        // date. It used to be swallowed (consumed, then overwritten).
        if (!result.time) result.time = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
        else parts.push(token);
        continue;
      }
    }

    // DD/MM/YYYY
    const dmyMatch = token.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (dmyMatch) {
      const date = `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
      // 31/02/2026 is not a day: it stays in the title instead of becoming a
      // due date the server refuses (or, worse, one that sorts before March).
      if (!isValidDateStr(date)) {
        parts.push(token);
        continue;
      }
      if (!result.due) result.due = { date };
      else parts.push(token);
      continue;
    }

    // YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(token)) {
      if (!isValidDateStr(token)) {
        parts.push(token);
        continue;
      }
      if (!result.due) result.due = { date: token };
      else parts.push(token);
      continue;
    }

    const lower = token.toLowerCase();

    // Day words (aujourd'hui, demain, hier, today…) and weekday words, both
    // from the shared localized-dates tables. hasOwn, not `in`: those tables
    // are plain objects, so a title holding "constructor" or "__proto__" read
    // a prototype member (a `{}.date`, or an exception out of parseQuickAdd)
    // instead of an unknown word.
    if (Object.hasOwn(DAY_WORDS, lower)) {
      if (!result.due) result.due = { date: addDays(todayStr(), DAY_WORDS[lower].days) };
      else parts.push(token);
      continue;
    }
    if (Object.hasOwn(WEEKDAY_WORDS, lower)) {
      if (!result.due) {
        // Next occurrence, today excluded: "saturday" typed on a Saturday is
        // the Saturday of next week (the filter reads the word the other way
        // round, see nextWeekdayDate).
        result.due = { date: nextWeekdayDate(WEEKDAY_WORDS[lower], false) };
      } else {
        parts.push(token);
      }
      continue;
    }

    parts.push(token);
  }

  result.title = parts.join(" ").replace(/\s+/g, " ").trim();
  if (result.time) {
    if (result.due) {
      result.due.time = result.time;
    } else {
      // A time with no date: today, or tomorrow once that time has passed -
      // the rule of OpenTodo's own quick add, which is given the device's
      // clock for the same reason. Dropping the time instead (the token is
      // consumed, so it leaves the title too) lost it silently.
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      result.due = {
        date: result.time <= hhmm ? addDays(todayStr(), 1) : todayStr(),
        time: result.time,
      };
    }
  }
  return result;
}

/**
 * PATCH payload of the context menu's quick due-date entries ("Today",
 * "Tomorrow", "Next week"): only `due`, and null when the task already falls
 * on that day.
 *
 * Replanning to the day the task already has keeps the time (and the
 * timezone) it carries, the way the inline edit does (`buildQuickAddPatch`):
 * writing a bare date used to drop the hour of a task already due that day
 * for no change of date at all (B100).
 */
export function quickDuePatch(task: Task, date: string): Partial<Task> | null {
  if (task.due && task.due.date === date) return null;
  return { due: { date } };
}

/**
 * PATCH payload for an inline title edit: only the fields the typed text
 * actually changes, compared to the task itself. Comparing the raw text
 * would be wrong — a title that already carries "@label" or "#project" is
 * unchanged when the name is picked from the popup, yet the label/project
 * must still be attached. A field the text says nothing about is never
 * touched (it cannot clear a value by omission).
 */
export function buildQuickAddPatch(task: Task, qa: QuickAddResult): Partial<Task> {
  const patch: Partial<Task> = {};

  // An emptied title is ignored, not sent: the server refuses empty titles.
  const titleChanged = Boolean(qa.title) && qa.title !== task.title;
  if (titleChanged) patch.title = qa.title;

  if (qa.due) {
    // Text that only names a day keeps a time the task already has on that
    // same day: saving an unchanged title must not drop it.
    const due = qa.due.time == null && task.due?.time && task.due.date === qa.due.date
      ? { ...qa.due, time: task.due.time }
      : qa.due;
    if (!dueEquals(task.due, due)) patch.due = due;
  }

  if (qa.priority != null && qa.priority !== (task.priority ?? 4)) {
    patch.priority = qa.priority;
  }

  if (qa.labels.length > 0) {
    const current = task.labels ?? [];
    // Add-only: a label the text does not mention is never removed (labels
    // are removed in the task editor), so validating the field without
    // touching it cannot drop one.
    const next = [...current, ...qa.labels.filter((id) => !current.includes(id))];
    const sameLabels = next.length === current.length;
    if (!sameLabels) patch.labels = next;
  }

  if (qa.projectId && qa.projectId !== (task.project_id ?? null)) {
    patch.project_id = qa.projectId;
  }

  return patch;
}
