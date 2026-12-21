import { TEST_DIR, freshDb } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { all, resetDb } from "../../lib/db";

// scripts/cron.ts runs its job (and may call process.exit) as soon as it is loaded, so it is run as a child process
// against a temp database, with every mail setting emptied: nothing can be sent.
const ROOT = path.resolve(__dirname, "../..");
function cron(arg: string | null, dbFile: string) {
  const env = { ...process.env, MR_DATA_DIR: TEST_DIR, MR_DB_FILE: dbFile, SMTP_HOST: "", SMTP_USER: "", SMTP_PASS: "", MR_MAIL_TEST_TO: "", APP_URL: "http://localhost:3999" };
  const args = ["--import", "tsx", path.join(ROOT, "scripts/cron.ts"), ...(arg ? [arg] : [])];
  return spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });
}

test("cron: unknown or missing job prints the usage and exits 2", () => {
  const db = path.join(TEST_DIR, "cron-usage.db");
  for (const a of [null, "monthly"]) {
    const r = cron(a, db);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /Usage: tsx scripts\/cron\.ts weekly\|overdue\|auto/);
  }
});

test("cron overdue on a fresh database: nothing to send", () => {
  const r = cron("overdue", path.join(TEST_DIR, "cron-overdue.db"));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "Nothing to send.");
});

test("cron weekly: one line per company; the emails are only saved in the Outbox", async () => {
  const file = path.join(TEST_DIR, "cron-weekly.db");
  const r = cron("weekly", file);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.deepEqual(lines.map((l) => l.split(":")[0]), ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"]);
  for (const l of lines) assert.match(l, /Email is off \(no mail server is set up in \.env\.local\)/);
  await freshDb("unused");
  resetDb();
  process.env.MR_DB_FILE = file;
  const rows = all<any>("SELECT status, subject FROM mr_mail_log");
  assert.ok(rows.length >= 3);
  assert.ok(rows.every((x) => x.status === "off" || x.status === "skipped"), "nothing queued for sending");
  assert.ok(rows.every((x) => /^Material Requests weekly report — /.test(x.subject)));
  resetDb();
});

test("cron auto: one pass of the reminders, at any hour", () => {
  const r = cron("auto", path.join(TEST_DIR, "cron-auto.db"));
  assert.equal(r.status, 0, r.stderr);
  // Nothing is waiting in a fresh database, except the weekly report when the pass happens on a Friday from 08:00 Dubai.
  const out = r.stdout.trim();
  assert.ok(out === "Nothing to send." || /weekly report/.test(out), out);
});
