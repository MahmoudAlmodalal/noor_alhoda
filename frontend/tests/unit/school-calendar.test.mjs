import assert from "node:assert/strict";
import test from "node:test";
import {
  addCalendarDays, isCalendarDate, schoolWeekStart, todayISOInTimeZone, weekdayForCalendarDate,
} from "../../src/lib/dates/local.ts";

test("Saturday to Thursday starts and ends on fixed calendar dates", () => {
  assert.equal(schoolWeekStart("2026-12-12"), "2026-12-12");
  assert.equal(schoolWeekStart("2026-12-17"), "2026-12-12");
  assert.equal(addCalendarDays("2026-12-12", 5), "2026-12-17");
  assert.equal(weekdayForCalendarDate("2026-12-18"), "fri");
});

test("the Gaza calendar advances before UTC at midnight in winter", () => {
  const gazaDate = todayISOInTimeZone("Asia/Gaza", new Date("2026-12-11T22:30:00Z"));
  assert.equal(gazaDate, "2026-12-12");
  assert.equal(schoolWeekStart(gazaDate), gazaDate);
});

test("calendar arithmetic handles DST weekends, year rollover and invalid input", () => {
  assert.equal(schoolWeekStart("2026-03-08"), "2026-03-07");
  assert.equal(addCalendarDays("2026-12-31", 1), "2027-01-01");
  assert.equal(isCalendarDate("2026-02-30"), false);
  assert.throws(() => schoolWeekStart("not a date"), RangeError);
});
