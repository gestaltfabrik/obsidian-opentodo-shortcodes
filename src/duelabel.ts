import { moment } from "obsidian";
import { todayStr, addDays } from "./dates";

/**
 * The label a due date is shown with ("today", "tomorrow", "Monday",
 * "12 Jan"), pulled out of the renderer so it can be unit-tested - the
 * renderer calls it once per row on every render.
 */

/** One value per key, built on first use. */
export function memoByKey<T>(build: (key: string) => T): (key: string) => T {
  const cache = new Map<string, T>();
  return (key: string): T => {
    let hit = cache.get(key);
    if (hit === undefined) {
      hit = build(key);
      cache.set(key, hit);
    }
    return hit;
  };
}

// Constructing an Intl formatter is the expensive part (locale data lookup):
// a block renders dozens of rows, and re-renders on every store notification.
const relativeDayFormat = memoByKey(
  (lang) => new Intl.RelativeTimeFormat(lang, { numeric: "auto" }),
);
const weekdayFormat = memoByKey((lang) => new Intl.DateTimeFormat(lang, { weekday: "long" }));
const shortDayFormat = memoByKey(
  (lang) => new Intl.DateTimeFormat(lang, { day: "numeric", month: "short" }),
);

export function formatDueLabel(dateStr: string): string {
  const today = todayStr();
  const tomorrowStr = addDays(today, 1);
  const yesterdayStr = addDays(today, -1);

  const lang = moment.locale() || "fr-FR";

  if (dateStr === today) return relativeDayFormat(lang).format(0, "day");
  if (dateStr === tomorrowStr) return relativeDayFormat(lang).format(1, "day");
  if (dateStr === yesterdayStr) return relativeDayFormat(lang).format(-1, "day");

  const d = new Date(dateStr + "T00:00:00");
  const todayDate = new Date(today + "T00:00:00");
  const diffDays = Math.round((d.getTime() - todayDate.getTime()) / 86400000);
  if (diffDays > 0 && diffDays <= 6) return weekdayFormat(lang).format(d);

  return shortDayFormat(lang).format(d);
}
