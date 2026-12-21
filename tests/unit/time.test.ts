import "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { daysAgo, daysFromToday, fmtDate, fmtDateTime, now, today, year } from "../../lib/time";

test("now/today/year are Dubai time (UTC+4), whatever the server zone", () => {
  const d = new Date("2026-12-31T21:30:00Z"); // 01:30 on 1 Jan 2027 in Dubai
  assert.equal(now(d), "2027-01-01 01:30:00");
  assert.equal(today(d), "2027-01-01");
  assert.equal(year(d), 2027);
  assert.equal(now(new Date("2026-06-15T08:00:00Z")), "2026-06-15 12:00:00");
});

test("daysFromToday / daysAgo move by whole days", () => {
  const t = Date.parse(today() + "T00:00:00Z");
  assert.equal((Date.parse(daysFromToday(3) + "T00:00:00Z") - t) / 864e5, 3);
  assert.equal((Date.parse(daysFromToday(-1) + "T00:00:00Z") - t) / 864e5, -1);
  assert.match(daysAgo(2), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.ok(daysAgo(2) < now());
});

test("fmtDate / fmtDateTime", () => {
  assert.equal(fmtDate("2026-12-19"), "19 Dec 2026");
  assert.equal(fmtDate("2026-01-05 10:09:33"), "5 Jan 2026");
  assert.equal(fmtDate(""), "");
  assert.equal(fmtDate(null), "");
  assert.equal(fmtDate("not a date"), "not a date");
  assert.equal(fmtDateTime("2026-12-19 10:09:33"), "19 Dec 2026 10:09");
  assert.equal(fmtDateTime("2026-12-19T09:47"), "19 Dec 2026 09:47");
  assert.equal(fmtDateTime("2026-12-19"), "19 Dec 2026");
  assert.equal(fmtDateTime(undefined), "");
});
