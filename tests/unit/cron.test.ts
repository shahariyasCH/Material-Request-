import { TEST_DIR, extraDb, freshDb, helpers, queryDb } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { GET } from "../../app/api/cron/route";
import { all, one, run } from "../../lib/db";
import { now } from "../../lib/time";

// scripts/cron.ts runs its job (and may call process.exit) as soon as it is loaded, so it is run as a child process
// against an empty test database of its own, with every mail setting emptied: nothing can be sent.
const ROOT = path.resolve(__dirname, "../..");
function cron(arg: string | null, dbName: string) {
  const env = { ...process.env, MR_DATA_DIR: TEST_DIR, DB_NAME: dbName, SMTP_HOST: "", SMTP_USER: "", SMTP_PASS: "", MR_MAIL_TEST_TO: "", APP_URL: "http://localhost:3999" };
  const args = ["--import", "tsx", path.join(ROOT, "scripts/cron.ts"), ...(arg ? [arg] : [])];
  return spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });
}

test("cron: unknown or missing job prints the usage and exits 2", async () => {
  const db = await extraDb("usage");
  for (const a of [null, "monthly"]) {
    const r = cron(a, db);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /Usage: tsx scripts\/cron\.ts weekly\|overdue\|auto/);
  }
});

test("cron overdue on a fresh database: nothing to send", async () => {
  const r = cron("overdue", await extraDb("overdue"));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "Nothing to send.");
});

test("cron weekly: one line per company; the emails are only saved in the Outbox", async () => {
  const db = await extraDb("weekly");
  const r = cron("weekly", db);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.deepEqual(lines.map((l) => l.split(":")[0]), ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"]);
  for (const l of lines) assert.match(l, /Email is off \(no mail server is set up in \.env\.local\)/);
  const rows = await queryDb<any>(db, "SELECT status, subject FROM mr_mail_log");
  assert.ok(rows.length >= 3);
  assert.ok(rows.every((x) => x.status === "off" || x.status === "skipped"), "nothing queued for sending");
  assert.ok(rows.every((x) => /^Procurement weekly report — /.test(x.subject)));
});

test("cron auto: one pass of the reminders, at any hour", async () => {
  const r = cron("auto", await extraDb("auto"));
  assert.equal(r.status, 0, r.stderr);
  // Nothing is waiting in a fresh database, except the weekly report when the pass happens on a Friday from 08:00 Dubai.
  const out = r.stdout.trim();
  assert.ok(out === "Nothing to send." || /weekly report/.test(out), out);
});

test("/api/cron: only with the key; backs up once a day (the whole mail log, restorable), then empties old sent emails", async () => {
  await freshDb();
  const h = await helpers();
  const big = `<p>it's; a "long" one\n${"x".repeat(200_000)}</p>`;
  for (let i = 0; i < 12; i++) await run("INSERT INTO mr_mail_log (company_id, to_addr, subject, html, status, created_at, attachments) VALUES (?,?,?,?,?,?,?)",
    h.madar, "a@ainalreempro.com", `mail ${i}`, big, "sent", now(new Date(Date.now() - (i < 2 ? 70 : 1) * 86400_000)), "[]");
  const before = await all<any>("SELECT id, html, attachments FROM mr_mail_log ORDER BY id");
  const keep = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "0123456789abcdef0123";
  try {
    assert.equal((await GET(new Request("http://x/api/cron?key=wrong"))).status, 404);
    const call = async () => { const r = await GET(new Request("http://x/api/cron?key=0123456789abcdef0123")); return { status: r.status, body: await r.json() }; };
    const r = await call();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.mail, [], "email is off here: nothing is sent again");
    assert.match(r.body.backup, /^mr-.*\.sql\.gz$/);
    const dir = path.join(TEST_DIR, "backups");
    assert.deepEqual(fs.readdirSync(dir), [r.body.backup], "no half-written file left");
    const sql = zlib.gunzipSync(fs.readFileSync(path.join(dir, r.body.backup))).toString("utf8");
    assert.equal(sql.match(/INSERT INTO `mr_mail_log`/g)!.length, before.length, "one INSERT per email, so a restore stays under MySQL's packet limit");
    const copy = await extraDb("restored");
    for (const stmt of sql.split(/;\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("--"))) await queryDb(copy, stmt);
    const got = await queryDb<any>(copy, "SELECT id, html, attachments FROM mr_mail_log WHERE subject LIKE 'mail %' ORDER BY id");
    assert.deepEqual(got.map((x) => ({ ...x })), before.map((x) => ({ ...x })), "every email is in the backup, whole");
    const rows = await all<any>("SELECT subject, html FROM mr_mail_log WHERE subject LIKE 'mail %' ORDER BY id");
    assert.deepEqual(rows.map((x) => !!x.html), [false, false, ...Array(10).fill(true)]);
    assert.equal((await call()).body.backup, null, "once a day");
  } finally {
    if (keep === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = keep;
  }
  assert.ok(await one("SELECT 1 FROM mr_jobs WHERE name='automation'"), "the reminders ran too");
});
