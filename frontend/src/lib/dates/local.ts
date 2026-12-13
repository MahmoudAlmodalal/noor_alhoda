export const DEFAULT_TIME_ZONE = "Asia/Gaza";

/**
 * Return the current calendar date in the requested IANA time zone.
 * Using Intl parts avoids the UTC day shift caused by toISOString().
 */
export function todayISOInTimeZone(
  timeZone: string = DEFAULT_TIME_ZONE,
  now: Date = new Date(),
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const values = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );

  return `${values.year}-${values.month}-${values.day}`;
}

const WEEKDAY_CODES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

function parseCalendarDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function isCalendarDate(value: string): boolean {
  return parseCalendarDate(value) !== null;
}

function requireCalendarDate(value: string): Date {
  const date = parseCalendarDate(value);
  if (!date) throw new RangeError("Expected a valid YYYY-MM-DD calendar date.");
  return date;
}

/** Move a date-only value by calendar days, independent of browser time zone. */
export function addCalendarDays(value: string, days: number): string {
  const date = requireCalendarDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function weekdayForCalendarDate(value: string) {
  return WEEKDAY_CODES[requireCalendarDate(value).getUTCDay()];
}

/** The center's Saturday on or before this calendar date. */
export function schoolWeekStart(value: string): string {
  const day = requireCalendarDate(value).getUTCDay();
  return addCalendarDays(value, -((day + 1) % 7));
}
