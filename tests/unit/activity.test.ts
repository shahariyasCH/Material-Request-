import { ensureDb } from "./_setup";
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { run, val } from "../../lib/db";
import { ACTIVITY_PAGE, ACTIVITY_PERIODS, activity, activityRange } from "../../lib/activity";
import { today } from "../../lib/time";

// ---------- activityRange (pure) ----------
const T = "2026-12-19"; // a Saturday

test("ACTIVITY_PERIODS / ACTIVITY_PAGE", () => {
  assert.deepEqual(ACTIVITY_PERIODS.map((p) => p.key), ["today", "week", "month", "all"]);
  assert.equal(ACTIVITY_PAGE, 50);
});

test("activityRange: nothing chosen or an unknown period is All, with no limits", () => {
  assert.deepEqual(activityRange({}, T), { period: "all", from: "", to: "" });
  assert.deepEqual(activityRange({ act: "all" }, T), { period: "all", from: "", to: "" });
  assert.deepEqual(activityRange({ act: "yesterday" }, T), { period: "all", from: "", to: "" });
});

test("activityRange: today", () => {
  assert.deepEqual(activityRange({ act: "today" }, T), { period: "today", from: T, to: T });
});

test("activityRange: this week starts on Monday", () => {
  assert.deepEqual(activityRange({ act: "week" }, "2026-12-19"), { period: "week", from: "2026-12-14", to: "2026-12-19" }); // Saturday
  assert.deepEqual(activityRange({ act: "week" }, "2026-12-14"), { period: "week", from: "2026-12-14", to: "2026-12-14" }); // Monday
  assert.deepEqual(activityRange({ act: "week" }, "2026-12-20"), { period: "week", from: "2026-12-14", to: "2026-12-20" }); // Sunday
  assert.deepEqual(activityRange({ act: "week" }, "2026-01-01"), { period: "week", from: "2025-12-29", to: "2026-01-01" }); // across a year
  assert.deepEqual(activityRange({ act: "week" }, "2026-03-01"), { period: "week", from: "2026-02-23", to: "2026-03-01" }); // across a month
});

test("activityRange: this month starts on the 1st", () => {
  assert.deepEqual(activityRange({ act: "month" }, T), { period: "month", from: "2026-12-01", to: T });
  assert.deepEqual(activityRange({ act: "month" }, "2026-02-01"), { period: "month", from: "2026-02-01", to: "2026-02-01" });
});

test("activityRange: chosen dates, either side may be blank; reversed dates are swapped", () => {
  assert.deepEqual(activityRange({ act: "dates", afrom: "2026-01-05", ato: "2026-01-09" }, T), { period: "dates", from: "2026-01-05", to: "2026-01-09" });
  assert.deepEqual(activityRange({ act: "dates", afrom: "2026-01-09", ato: "2026-01-05" }, T), { period: "dates", from: "2026-01-05", to: "2026-01-09" });
  assert.deepEqual(activityRange({ act: "dates", afrom: "2026-01-05" }, T), { period: "dates", from: "2026-01-05", to: "" });
  assert.deepEqual(activityRange({ act: "dates", ato: "2026-01-05" }, T), { period: "dates", from: "", to: "2026-01-05" });
});

test("activityRange: bad dates are dropped; none left means All", () => {
  assert.deepEqual(activityRange({ act: "dates" }, T), { period: "all", from: "", to: "" });
  assert.deepEqual(activityRange({ act: "dates", afrom: "05/01/2026", ato: "x" }, T), { period: "all", from: "", to: "" });
  assert.deepEqual(activityRange({ act: "dates", afrom: "2026-13-01", ato: "2026-01-05" }, T), { period: "dates", from: "", to: "2026-01-05" });
  assert.deepEqual(activityRange({ act: "dates", afrom: "2026-1-5" }, T), { period: "all", from: "", to: "" });
  assert.deepEqual(activityRange({ act: "dates", afrom: "2026-01-05' OR 1=1" }, T), { period: "all", from: "", to: "" });
});

test("activityRange: an impossible day like 30 Feb passes the check (actual behaviour)", () => {
  // QUESTION: Date.parse accepts 2026-02-30 (rolls to 2 Mar), so it is kept as typed. Harmless for the text compare.
  assert.deepEqual(activityRange({ act: "dates", afrom: "2026-02-30" }, T), { period: "dates", from: "2026-02-30", to: "" });
});

test("activityRange: default 'today' is Dubai today", () => {
  assert.deepEqual(activityRange({ act: "today" }), { period: "today", from: today(), to: today() });
});

// ---------- activity (database) ----------
let cid = 0, other = 0, testUser = 0;
const add = async (c: number, at: string, action = "A", user: number | null = testUser) =>
  (await run("INSERT INTO mr_history (company_id, entity, entity_id, ref, action, user_id, created_at) VALUES (?,?,?,?,?,?,?)", c, "request", 1, "R", action, user, at)).id;

const ids = { before: 0, start: 0, mid: 0, end: 0, after: 0 };
before(async () => {
  await ensureDb();
  cid = (await run("INSERT INTO companies (name) VALUES ('Activity Co')")).id;
  other = (await run("INSERT INTO companies (name) VALUES ('Activity Other')")).id;
  testUser = Number(await val("SELECT id FROM users WHERE email='shahariyaschatheri10@gmail.com'"));
  ids.before = await add(cid, "2026-01-04 23:59:59", "before");
  ids.start = await add(cid, "2026-01-05 00:00:00", "start");
  ids.mid = await add(cid, "2026-01-07 12:00:00", "mid", null);
  ids.end = await add(cid, "2026-01-09 23:59:59", "end");
  ids.after = await add(cid, "2026-01-10 00:00:00", "after");
  await add(other, "2026-01-07 12:00:00", "other company");
});

test("activity: company scoped, newest entry first, with the user's name", async () => {
  const r = await activity(cid, { from: "", to: "" });
  assert.equal(r.total, 5);
  assert.deepEqual(r.rows.map((x) => x.action), ["after", "end", "mid", "start", "before"]);
  assert.equal(r.rows[0].user_name, "Test");
  assert.equal(r.rows.find((x) => x.action === "mid")!.user_name, null);
  assert.deepEqual({ page: r.page, pages: r.pages }, { page: 1, pages: 1 });
});

test("activity: dates are inclusive on both days", async () => {
  const r = await activity(cid, { from: "2026-01-05", to: "2026-01-09" });
  assert.deepEqual(r.rows.map((x) => x.id), [ids.end, ids.mid, ids.start]);
  assert.equal(r.total, 3);
  assert.deepEqual((await activity(cid, { from: "2026-01-07", to: "" })).rows.map((x) => x.action), ["after", "end", "mid"]);
  assert.deepEqual((await activity(cid, { from: "", to: "2026-01-05" })).rows.map((x) => x.action), ["start", "before"]);
  assert.deepEqual((await activity(cid, { from: "2026-01-06", to: "2026-01-06" })).rows, []);
});

test("activity: an empty company has one empty page", async () => {
  const r = await activity(-1, { from: "", to: "" });
  assert.deepEqual(r, { rows: [], total: 0, page: 1, pages: 1 });
});

test("activity: 50 a page; page number clamped to 1..pages and floored", async () => {
  const big = (await run("INSERT INTO companies (name) VALUES ('Busy Co')")).id;
  for (let i = 0; i < 120; i++) await add(big, `2026-02-01 10:00:${String(i % 60).padStart(2, "0")}`, `n${i}`);
  const p1 = await activity(big, { from: "", to: "" });
  assert.equal(p1.total, 120);
  assert.equal(p1.pages, 3);
  assert.equal(p1.rows.length, 50);
  assert.equal(p1.rows[0].action, "n119");
  const p3 = await activity(big, { from: "", to: "" }, 3);
  assert.equal(p3.rows.length, 20);
  assert.equal(p3.rows.at(-1)!.action, "n0");
  assert.equal((await activity(big, { from: "", to: "" }, 99)).page, 3);
  assert.equal((await activity(big, { from: "", to: "" }, 0)).page, 1);
  assert.equal((await activity(big, { from: "", to: "" }, -4)).page, 1);
  assert.equal((await activity(big, { from: "", to: "" }, NaN)).page, 1);
  assert.equal((await activity(big, { from: "", to: "" }, 2.9)).page, 2);
  assert.equal((await activity(big, { from: "", to: "" }, 2)).rows[0].action, "n69");
});
