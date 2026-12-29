import { freshDb, extraDb, queryDb, TEST_DIR } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { all, one, run, val, tx, inTx, closeDb, hashPassword, checkPassword, setupCompany, DEFAULT_SITES } from "../../lib/db";
import { sqlDump, dailyBackup } from "../../lib/backup";
import { ROLE_PAGES } from "../../lib/shared";
import { daysFromToday } from "../../lib/time";

const madar = async () => Number(await val("SELECT id FROM companies WHERE name='Madar Alwadi'"));
const uid = async (email: string) => Number(await val("SELECT id FROM users WHERE email=?", email));

// ---------- seed ----------
test("seed: six demo users, only Test is admin, all active with construction access", async () => {
  const users = await all("SELECT name, email, is_admin, active, has_construction FROM users ORDER BY id");
  assert.deepEqual(users.map((u) => u.email), [
    "shahariyaschatheri10@gmail.com", "engineer@demo.local", "store@demo.local",
    "coordinator@demo.local", "purchase@demo.local", "accounts@demo.local",
  ]);
  assert.deepEqual(users.filter((u) => u.is_admin).map((u) => u.name), ["Test"]);
  assert.ok(users.every((u) => u.active === 1 && u.has_construction === 1));
});

test("seed: every user's password is test@1234 (no MR_SEED_PASSWORD set)", async () => {
  for (const u of await all<{ password_hash: string }>("SELECT password_hash FROM users")) {
    assert.match(u.password_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.ok(checkPassword("test@1234", u.password_hash));
  }
});

test("seed: three companies, each with the four default stores and default settings", async () => {
  const cos = await all<{ id: number; name: string; is_construction: number; active: number }>("SELECT * FROM companies ORDER BY id");
  assert.deepEqual(cos.map((c) => c.name), ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"]);
  for (const c of cos) {
    assert.equal(c.is_construction, 1);
    assert.equal(c.active, 1);
    const sites = await all("SELECT code, name, kind, store_name, active, radius_m FROM mr_sites WHERE company_id=? ORDER BY id", c.id);
    assert.deepEqual(sites.map((s) => [s.code, s.name, s.kind, s.store_name]), DEFAULT_SITES.map((s) => [s.code, s.name, s.kind, s.store]));
    assert.ok(sites.every((s) => s.active === 1 && s.radius_m === 300));
    const settings = Object.fromEntries((await all("SELECT name, value FROM mr_settings WHERE company_id=?", c.id)).map((r) => [r.name, r.value]));
    assert.deepEqual(settings, {
      stale_days: "7", vat_rate: "5", allow_self_approve: "0", report_to: "", new_request_cc: "",
      signer_title: "Purchase Officer", default_contact: "", tool_approval_threshold: "0",
    });
  }
});

test("seed: roles are the same in every company; the engineer has none", async () => {
  for (const c of await all<{ id: number }>("SELECT id FROM companies")) {
    const roles = await all("SELECT u.email, r.role, r.site_id FROM mr_roles r JOIN users u ON u.id=r.user_id WHERE r.company_id=? ORDER BY r.id", c.id);
    assert.deepEqual(roles.map((r) => `${r.email}:${r.role}`), [
      "shahariyaschatheri10@gmail.com:request_approver", "shahariyaschatheri10@gmail.com:settings",
      "store@demo.local:store_keeper", "coordinator@demo.local:coordinator",
      "purchase@demo.local:purchase_approver", "accounts@demo.local:accounts",
    ]);
    assert.ok(roles.every((r) => r.site_id === null));
  }
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_roles WHERE user_id=?", await uid("engineer@demo.local"))), 0);
});

test("seed: page access is ticked from each user's roles (fresh database backfills pages)", async () => {
  const pages = async (email: string) => (await all<{ page: string }>("SELECT page FROM user_pages WHERE user_id=? ORDER BY page", await uid(email))).map((p) => p.page);
  const want = (...roles: string[]) => [...new Set(roles.flatMap((r) => ROLE_PAGES[r]))].sort();
  assert.deepEqual(await pages("shahariyaschatheri10@gmail.com"), want("request_approver", "settings"));
  // Everyone who raised requests before keeps "Raise requests" (new_request); Accounts-only people never had it.
  const raise = (...roles: string[]) => [...want(...roles), "new_request"].sort();
  assert.deepEqual(await pages("store@demo.local"), raise("store_keeper"));
  assert.deepEqual(await pages("coordinator@demo.local"), raise("coordinator"));
  assert.deepEqual(await pages("purchase@demo.local"), raise("purchase_approver"));
  assert.deepEqual(await pages("accounts@demo.local"), want("accounts"));
  assert.deepEqual(await pages("engineer@demo.local"), ["new_request"]);
});

test("seed: suppliers per company", async () => {
  const sup = async (name: string) => (await all<{ name: string }>("SELECT s.name FROM co_suppliers s JOIN companies c ON c.id=s.company_id WHERE c.name=? ORDER BY s.id", name)).map((s) => s.name);
  assert.deepEqual(await sup("Madar Alwadi"), ["Al Noor Building Materials LLC", "Gulf Steel Trading"]);
  assert.deepEqual(await sup("AL MANKHOOL"), ["Emirates Tools & Hardware", "Al Noor Building Materials LLC"]);
  assert.deepEqual(await sup("TAJ ALSULTAN"), []);
});

test("seed: Madar items, the tool flag, and opening stock at JVC", async () => {
  const items = await all("SELECT name, unit, category, reorder_level, is_tool, hidden FROM mr_items WHERE company_id=? ORDER BY id", await madar());
  assert.deepEqual(items.map((i) => [i.name, i.unit, i.category, i.reorder_level, i.is_tool, i.hidden]), [
    ["Cement OPC 50kg", "bag", "Cement", 20, 0, 0],
    ["Steel rebar 12mm", "ton", "Steel", 2, 0, 0],
    ["Plywood 18mm", "sheet", "Timber", 10, 0, 0],
    ["Concrete vibrator", "pcs", "Tools", 0, 1, 0],
  ]);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_items WHERE company_id<>?", await madar())), 0);
  const led = await all(
    `SELECT i.name, s.code, l.movement, l.qty, l.reason FROM mr_stock_ledger l JOIN mr_items i ON i.id=l.item_id JOIN mr_sites s ON s.id=l.site_id ORDER BY l.id`);
  assert.deepEqual(led.map((l) => [l.name, l.code, l.movement, l.qty]), [
    ["Cement OPC 50kg", "JVC", "opening", 120],
    ["Steel rebar 12mm", "JVC", "opening", 5],
    ["Concrete vibrator", "JVC", "opening", 2],
  ]);
  assert.ok(led.every((l) => l.reason === "Opening stock (seed)"));
});

test("seed: email settings row exists, on, with the default sender name", async () => {
  const e = (await one("SELECT * FROM app_email_settings"))!;
  assert.equal(e.id, 1);
  assert.equal(e.enabled, 1);
  assert.equal(e.from_name, "Procurement");
  assert.equal(Number(await val("SELECT COUNT(*) FROM app_email_settings")), 1);
});

// ---------- all / one / run / val ----------
test("all: plain objects in query order; empty array when nothing matches", async () => {
  const rows = await all("SELECT id, name FROM companies ORDER BY id");
  assert.equal(rows.length, 3);
  assert.deepEqual({ ...rows[0] }, { id: rows[0].id, name: "Madar Alwadi" });
  assert.deepEqual(await all("SELECT * FROM companies WHERE id=?", -1), []);
});

test("one: first row, undefined when none", async () => {
  const r = await one<{ name: string }>("SELECT name FROM companies WHERE id=?", await madar());
  assert.deepEqual({ ...r }, { name: "Madar Alwadi" });
  assert.equal(await one("SELECT * FROM companies WHERE id=?", -1), undefined);
});

test("val: first column of the first row, undefined when none; counts and sums are numbers", async () => {
  assert.equal(await val("SELECT name, id FROM companies WHERE id=?", await madar()), "Madar Alwadi");
  assert.equal(await val("SELECT COUNT(*) FROM companies"), 3);
  assert.equal(await val("SELECT name FROM companies WHERE id=?", -1), undefined);
  assert.equal(await val("SELECT NULL"), null);
  assert.equal(await val("SELECT SUM(qty) FROM mr_stock_ledger"), 127);
  assert.equal(await val("SELECT COALESCE(SUM(qty), 0) FROM mr_stock_ledger WHERE id=-1"), 0);
});

test("run: returns the new row id and the number of rows matched (even when a value does not change)", async () => {
  const r = await run("INSERT INTO mr_sequences (name, value) VALUES (?, ?)", "T-RUN", 1);
  assert.equal(typeof r.id, "number");
  assert.equal(r.changes, 1);
  await run("INSERT INTO mr_sequences (name, value) VALUES (?, ?)", "T-RUN2", 1);
  assert.equal((await run("UPDATE mr_sequences SET value=value+1 WHERE name LIKE 'T-RUN%'")).changes, 2);
  assert.equal((await run("UPDATE mr_sequences SET value=value WHERE name LIKE 'T-RUN%'")).changes, 2, "matched, as SQLite counted");
  assert.equal((await run("DELETE FROM mr_sequences WHERE name='nope'")).changes, 0);
});

test("parameters: positional ? values bind in order (no SQL injection through values); undefined is NULL", async () => {
  assert.equal(await val("SELECT COUNT(*) FROM companies WHERE name=?", "x' OR '1'='1"), 0);
  assert.equal(await val("SELECT ? IS NULL", undefined), 1);
});

test("text: exact (case and spaces matter) like SQLite, except e-mail addresses", async () => {
  assert.equal(await val("SELECT COUNT(*) FROM companies WHERE name='madar alwadi'"), 0);
  assert.equal(await val("SELECT COUNT(*) FROM companies WHERE name='Madar Alwadi'"), 1);
  assert.equal(await val("SELECT COUNT(*) FROM users WHERE email='STORE@demo.local'"), 1, "e-mail is case-insensitive");
  await assert.rejects(run("INSERT INTO users (name, email, password_hash, created_at) VALUES ('x', 'Store@Demo.Local', 'x', 'x')"), /Duplicate/);
  assert.equal(await val("SELECT 'Ünïcödé ✓ عربي'"), "Ünïcödé ✓ عربي");
});

test("dates: kept as the text that was written", async () => {
  const id = (await run("INSERT INTO mr_jobs (name, ran_at) VALUES ('T-DATE', '2026-01-02 03:04:05')")).id;
  assert.ok(id >= 0);
  assert.equal(await val("SELECT ran_at FROM mr_jobs WHERE name='T-DATE'"), "2026-01-02 03:04:05");
});

// ---------- tx ----------
test("tx: commits and returns fn's value", async () => {
  const r = await tx(async () => {
    await run("INSERT INTO mr_sequences (name, value) VALUES ('T-TX-OK', 7)");
    assert.equal(inTx(), true);
    return 42;
  });
  assert.equal(r, 42);
  assert.equal(inTx(), false);
  assert.equal(await val("SELECT value FROM mr_sequences WHERE name='T-TX-OK'"), 7);
});

test("tx: a throw rolls everything back and the error passes through", async () => {
  const err = new Error("boom");
  await assert.rejects(tx(async () => {
    await run("INSERT INTO mr_sequences (name, value) VALUES ('T-TX-BAD', 1)");
    throw err;
  }), (e) => e === err);
  assert.equal(await val("SELECT value FROM mr_sequences WHERE name='T-TX-BAD'"), undefined);
  // Usable again (no open transaction or lock left behind).
  assert.equal(await tx(async () => 1), 1);
  assert.equal(inTx(), false);
});

test("tx: nested calls join the outer transaction; an inner throw undoes the outer work too", async () => {
  await assert.rejects(tx(async () => {
    await run("INSERT INTO mr_sequences (name, value) VALUES ('T-NEST-OUT', 1)");
    await tx(async () => {
      await run("INSERT INTO mr_sequences (name, value) VALUES ('T-NEST-IN', 1)");
      throw new Error("inner");
    });
  }), /inner/);
  assert.equal(await val("SELECT COUNT(*) FROM mr_sequences WHERE name LIKE 'T-NEST%'"), 0);
  await tx(async () => {
    await run("INSERT INTO mr_sequences (name, value) VALUES ('T-NEST-A', 1)");
    await tx(async () => await run("INSERT INTO mr_sequences (name, value) VALUES ('T-NEST-B', 1)"));
  });
  assert.equal(await val("SELECT COUNT(*) FROM mr_sequences WHERE name LIKE 'T-NEST%'"), 2);
});

test("tx: an inner throw caught inside the outer fn keeps the inner rows (no savepoints)", async () => {
  await tx(async () => {
    try {
      await tx(async () => {
        await run("INSERT INTO mr_sequences (name, value) VALUES ('T-CAUGHT', 1)");
        throw new Error("x");
      });
    } catch {}
  });
  assert.equal(await val("SELECT value FROM mr_sequences WHERE name='T-CAUGHT'"), 1);
});

test("tx: writers take turns, so a read-then-write cannot be overtaken (no lost update)", async () => {
  await run("INSERT INTO mr_sequences (name, value) VALUES ('T-TURNS', 0)");
  const bump = () => tx(async () => {
    const v = Number(await val("SELECT value FROM mr_sequences WHERE name='T-TURNS'"));
    await new Promise((r) => setTimeout(r, 5));
    await run("UPDATE mr_sequences SET value=? WHERE name='T-TURNS'", v + 1);
  });
  await Promise.all(Array.from({ length: 10 }, bump));
  assert.equal(await val("SELECT value FROM mr_sequences WHERE name='T-TURNS'"), 10);
});

test("tx: queries outside the transaction do not see its rows until it commits", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const t = tx(async () => {
    await run("INSERT INTO mr_sequences (name, value) VALUES ('T-ISO', 1)");
    await gate;
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await val("SELECT COUNT(*) FROM mr_sequences WHERE name='T-ISO'"), 0);
  release();
  await t;
  assert.equal(await val("SELECT COUNT(*) FROM mr_sequences WHERE name='T-ISO'"), 1);
});

test("foreign keys are enforced", async () => {
  await assert.rejects(run("INSERT INTO mr_zones (site_id, name) VALUES (-5, 'x')"), /foreign key/i);
});

// ---------- passwords ----------
test("hashPassword: scrypt$salt$hash with a fresh salt each time", () => {
  const a = hashPassword("secret");
  const b = hashPassword("secret");
  assert.match(a, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(a, b);
});

test("checkPassword: right password true, wrong or differently-cased false", () => {
  const h = hashPassword("Secret pw 1!");
  assert.equal(checkPassword("Secret pw 1!", h), true);
  assert.equal(checkPassword("secret pw 1!", h), false);
  assert.equal(checkPassword("Secret pw 1", h), false);
  assert.equal(checkPassword("", h), false);
  assert.equal(checkPassword("", hashPassword("")), true);
});

test("checkPassword: malformed stored hash is false, never throws", () => {
  for (const bad of ["", "plain-text", "scrypt", "scrypt$", "scrypt$abcd", "scrypt$$abcd", "scrypt$salt$", "scrypt$salt$zz", "scrypt$salt$abcd"]) {
    assert.equal(checkPassword("x", bad), false, bad);
  }
  // Right salt but a truncated hash.
  const h = hashPassword("x");
  assert.equal(checkPassword("x", h.slice(0, -2)), false);
});

// ---------- setupCompany ----------
test("setupCompany: a new company gets the four stores and default settings; running again changes nothing", async () => {
  const cid = (await run("INSERT INTO companies (name) VALUES ('Setup Co')")).id;
  await setupCompany(cid);
  assert.deepEqual((await all("SELECT code FROM mr_sites WHERE company_id=? ORDER BY id", cid)).map((s) => s.code), ["JVC", "AYL", "PPL", "AWS"]);
  await run("UPDATE mr_settings SET value='12' WHERE company_id=? AND name='stale_days'", cid);
  await setupCompany(cid);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_sites WHERE company_id=?", cid)), 4);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_settings WHERE company_id=?", cid)), 8);
  assert.equal(await val("SELECT value FROM mr_settings WHERE company_id=? AND name='stale_days'", cid), "12", "existing value kept");
});

test("setupCompany: a company that already has stores gets no new ones, but missing settings are filled in", async () => {
  const cid = (await run("INSERT INTO companies (name) VALUES ('Has Store Co')")).id;
  await run("INSERT INTO mr_sites (company_id, code, name, store_name) VALUES (?, 'X1', 'Own site', 'Own store')", cid);
  await setupCompany(cid);
  assert.deepEqual((await all("SELECT code FROM mr_sites WHERE company_id=?", cid)).map((s) => s.code), ["X1"]);
  assert.equal(await val("SELECT value FROM mr_settings WHERE company_id=? AND name='vat_rate'", cid), "5");
});

test("DEFAULT_SITES: four stores with unique codes", () => {
  assert.equal(DEFAULT_SITES.length, 4);
  assert.equal(new Set(DEFAULT_SITES.map((s) => s.code)).size, 4);
  assert.deepEqual(DEFAULT_SITES.map((s) => s.kind), ["project", "building", "building", "yard"]);
});

// ---------- start-up ----------
test("start-up: opening the same database again is safe and does not re-seed", async () => {
  await freshDb("reopen");
  const before = { users: await val("SELECT COUNT(*) FROM users"), sites: await val("SELECT COUNT(*) FROM mr_sites"), pages: await val("SELECT COUNT(*) FROM user_pages") };
  await run("DELETE FROM user_pages WHERE user_id=?", await uid("store@demo.local")); // the admin unticked pages
  await closeDb();
  const again = { users: await val("SELECT COUNT(*) FROM users"), sites: await val("SELECT COUNT(*) FROM mr_sites") };
  assert.deepEqual(again, { users: before.users, sites: before.sites });
  // Pages are only backfilled on a fresh database, so an untick survives a restart.
  assert.equal(Number(await val("SELECT COUNT(*) FROM user_pages WHERE user_id=?", await uid("store@demo.local"))), 0);
  await closeDb();
  assert.equal(await val("SELECT COUNT(*) FROM users"), before.users);
});

test("start-up: a new database gets every table, column and index, and is marked as on the new flow", async () => {
  await freshDb("new");
  const tables = (await all<{ t: string }>("SELECT TABLE_NAME t FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()")).map((r) => r.t).sort();
  assert.deepEqual(tables, ["app_email_settings", "app_push_keys", "app_wa_settings", "co_suppliers", "companies", "mr_borrowers", "mr_email_actions", "mr_floors", "mr_gin_lines", "mr_gins", "mr_grn_lines", "mr_grns",
    "mr_history", "mr_issue_lines", "mr_issue_returns", "mr_issues", "mr_items", "mr_jobs", "mr_line_returns", "mr_mail_log", "mr_once", "mr_po_docs", "mr_po_lines", "mr_pos", "mr_push_subs", "mr_request_lines", "mr_requests", "mr_roles",
    "mr_sequences", "mr_settings", "mr_sites", "mr_stock_ledger", "mr_tool_complaints", "mr_wa_contacts", "mr_wa_log", "mr_zones", "sessions", "user_pages", "users"]);
  const engines = await all<{ e: string }>("SELECT DISTINCT ENGINE e FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()");
  assert.deepEqual(engines.map((r) => r.e), ["InnoDB"], "transactions and foreign keys need InnoDB");
  assert.ok(await val("SELECT ran_at FROM mr_jobs WHERE name='migrate:flow-v2'"));
  assert.ok(await val("SELECT ran_at FROM mr_jobs WHERE name='migrate:issue-page'"));
  for (const ix of ["ix_po_docs", "ix_hist_co", "ix_ledger_co"]) {
    assert.ok(Number(await val("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND INDEX_NAME=?", ix)) > 0, ix);
  }
  const cols = async (t: string) => await all<{ name: string; dflt: string | null }>(
    "SELECT COLUMN_NAME name, COLUMN_DEFAULT dflt FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION", t);
  assert.ok((await cols("mr_pos")).some((c) => c.name === "proforma_at"));
  const docCols = await cols("mr_po_docs");
  assert.deepEqual(docCols.map((c) => c.name), ["id", "company_id", "po_id", "kind", "file", "original_name", "doc_ref", "amount", "notes", "uploaded_by", "uploaded_at", "doc_date", "uploaded_via", "grn_id"]);
  assert.match(String(docCols.find((c) => c.name === "kind")!.dflt), /proforma/);
  assert.ok(ROLE_PAGES.accounts.includes("accounts"));
  assert.equal(await val("SELECT COUNT(*) FROM user_pages WHERE user_id=? AND page='accounts'", await uid("accounts@demo.local")), 1);
});

test("start-up: an item given out as a material that is a tool now must come back; only once", async () => {
  await freshDb("tool-returns");
  const cid = Number(await val("SELECT company_id FROM mr_sites WHERE code='JVC'")), site = Number(await val("SELECT id FROM mr_sites WHERE code='JVC'")), u = await uid("store@demo.local");
  const item = async (tool: number, name: string) => (await run("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,?,'pcs','',0,'2026-01-01 00:00:00',?)", cid, name, tool)).id;
  const issued = async (no: string, it: number) => {
    const id = (await run("INSERT INTO mr_issues (company_id, number, site_id, to_kind, location, issued_by, issued_at, closed_at) VALUES (?,?,?,'site','Block A',?,'2026-01-01 00:00:00','2026-01-01 00:00:00')", cid, no, site, u)).id;
    await run("INSERT INTO mr_issue_lines (issue_id, item_id, qty, is_tool) VALUES (?,?,1,0)", id, it);
    return id;
  };
  const drill = await issued("ISS-1", await item(1, "Drill X")), sand = await issued("ISS-2", await item(0, "Sand X"));
  // Its drill came back late long ago; the grinder on it counted as a material then.
  const mixed = await issued("ISS-3", await item(1, "Grinder X"));
  await run("INSERT INTO mr_issue_lines (issue_id, item_id, qty, is_tool, returned_qty) VALUES (?,?,1,1,1)", mixed, await item(1, "Drill Y"));
  await run("UPDATE mr_issues SET expected_return='2026-01-05', overdue_stage=3 WHERE id=?", mixed);
  // An open request whose item is a tool now: its type must follow, for the approval limit.
  const rq = (await run("INSERT INTO mr_requests (company_id, number, site_id, type, requested_by, required_by, created_at) VALUES (?,'MRF-T-1',?,'material',?,'2027-01-01 08:00','2026-01-01 00:00:00')", cid, site, u)).id;
  await run("INSERT INTO mr_request_lines (request_id, line_no, description, unit, qty, est_price, item_id, is_tool, status) VALUES (?,1,'Saw X','pcs',1,8000,?,0,'pending_approval')", rq, await item(1, "Saw X"));
  await run("DELETE FROM mr_jobs WHERE name='migrate:tool-returns'");
  await closeDb();
  const get = async (id: number) => (await all<any>("SELECT i.closed_at, i.expected_return, l.is_tool FROM mr_issues i JOIN mr_issue_lines l ON l.issue_id=i.id WHERE i.id=?", id))[0];
  const d = await get(drill), sd = await get(sand);
  assert.deepEqual([d.closed_at, d.expected_return, d.is_tool], [null, daysFromToday(7), 1]);
  assert.ok(sd.closed_at && !sd.is_tool, "a material stays used up");
  const mx = (await all<any>("SELECT closed_at, expected_return, overdue_stage FROM mr_issues WHERE id=?", mixed))[0];
  assert.deepEqual([mx.closed_at, mx.expected_return, mx.overdue_stage], [null, daysFromToday(7), 0], "a new date and fresh reminders");
  assert.equal(await val("SELECT type FROM mr_requests WHERE id=?", rq), "tool");
  await run("UPDATE mr_issues SET expected_return='2026-02-01' WHERE id=?", drill);
  await closeDb();
  assert.equal((await get(drill)).expected_return, "2026-02-01", "only once");
});

test("start-up: Issue to Site is given once to whoever could open Receiving", async () => {
  await freshDb("issue-page");
  const store = await uid("store@demo.local"), eng = await uid("engineer@demo.local");
  await run("DELETE FROM user_pages WHERE page='issue'");
  await run("INSERT IGNORE INTO user_pages (user_id, page) VALUES (?, 'receiving')", eng);
  await run("DELETE FROM mr_jobs WHERE name='migrate:issue-page'");
  await closeDb();
  const has = async (u: number) => Number(await val("SELECT COUNT(*) FROM user_pages WHERE user_id=? AND page='issue'", u));
  assert.equal(await has(store), 1);
  assert.equal(await has(eng), 1);
  await run("DELETE FROM user_pages WHERE page='issue' AND user_id=?", eng); // unticked by the admin
  await closeDb();
  assert.equal(await has(eng), 0, "only once");
});

// ---------- copying the old SQLite database across ----------
function oldSqlite(file: string) {
  fs.rmSync(file, { force: true });
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0, has_construction INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      dropped_column TEXT);
    INSERT INTO users (id, name, email, password_hash, is_admin, created_at, dropped_column) VALUES
      (7, 'Old Admin', 'old@x.local', 'scrypt$aa$bb', 1, '2025-01-01 00:00:00', 'gone'), (9, 'Ünïcödé عربي', 'u@x.local', 'scrypt$cc$dd', 0, '2025-01-02 00:00:00', NULL);
    CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT NOT NULL, is_construction INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO companies VALUES (3, 'OldCo', 1, 1);
    CREATE TABLE mr_sites (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'project',
      store_name TEXT, active INTEGER NOT NULL DEFAULT 1, radius_m INTEGER NOT NULL DEFAULT 300);
    INSERT INTO mr_sites (id, company_id, code, name, store_name) VALUES (11, 3, 'OLD', 'Old site', 'Old store');
    CREATE TABLE mr_settings (company_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (company_id, key));
    INSERT INTO mr_settings VALUES (3, 'vat_rate', '5'), (3, 'stale_days', '9');
    CREATE TABLE mr_sequences (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT INTO mr_sequences VALUES ('MRF-OLD-2026', 41);
    CREATE TABLE mr_items (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL, category TEXT,
      reorder_level REAL NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, is_tool INTEGER NOT NULL DEFAULT 0);
    INSERT INTO mr_items (id, company_id, name, unit, reorder_level, created_at) VALUES (21, 3, 'Sand', 'bag', '12.5', 'x'), (22, 3, 'Gravel', 'bag', '', 'x');
    CREATE TABLE mr_stock_ledger (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, item_id INTEGER NOT NULL, site_id INTEGER NOT NULL,
      movement TEXT NOT NULL, qty REAL NOT NULL, reason TEXT, user_id INTEGER, created_at TEXT NOT NULL);
    INSERT INTO mr_stock_ledger VALUES (31, 3, 21, 11, 'opening', 40, NULL, 7, '2025-01-03 00:00:00');
    CREATE TABLE mr_jobs (key TEXT PRIMARY KEY, ran_at TEXT NOT NULL);
    INSERT INTO mr_jobs VALUES ('migrate:flow-v2', '2025-06-01 00:00:00');
    CREATE TABLE app_email_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, from_name TEXT);
    INSERT INTO app_email_settings VALUES (1, 0, 'Old sender');
    CREATE TABLE some_old_table (id INTEGER PRIMARY KEY);
  `);
  old.close();
}

test("import: on the first start an empty MySQL database gets everything from the old SQLite file, ids kept, file untouched", async (t) => {
  const file = path.join(TEST_DIR, "old.db");
  oldSqlite(file);
  const bytes = fs.readFileSync(file);
  process.env.MR_IMPORT_SQLITE = "1";
  process.env.MR_SQLITE_FILE = file;
  t.after(() => { process.env.MR_IMPORT_SQLITE = "0"; delete process.env.MR_SQLITE_FILE; });
  await freshDb("import");
  // No demo data: the old users came across instead.
  assert.deepEqual((await all("SELECT id, name, email, is_admin FROM users ORDER BY id")).map((u) => ({ ...u })), [
    { id: 7, name: "Old Admin", email: "old@x.local", is_admin: 1 }, { id: 9, name: "Ünïcödé عربي", email: "u@x.local", is_admin: 0 }]);
  assert.deepEqual((await all("SELECT id, name FROM companies")).map((c) => [c.id, c.name]), [[3, "OldCo"]]);
  assert.deepEqual((await all("SELECT name, value FROM mr_settings WHERE company_id=3 ORDER BY name")).map((r) => [r.name, r.value]),
    [["stale_days", "9"], ["vat_rate", "5"]], "the old key column is name now");
  assert.equal(await val("SELECT value FROM mr_sequences WHERE name='MRF-OLD-2026'"), 41);
  assert.deepEqual((await all("SELECT id, reorder_level FROM mr_items ORDER BY id")).map((i) => [i.id, i.reorder_level]), [[21, 12.5], [22, 0]], "text numbers become numbers");
  assert.equal(await val("SELECT SUM(qty) FROM mr_stock_ledger WHERE item_id=21 AND site_id=11"), 40);
  assert.deepEqual({ ...(await one("SELECT enabled, from_name FROM app_email_settings"))! }, { enabled: 0, from_name: "Old sender" });
  assert.equal(await val("SELECT COUNT(*) FROM app_email_settings"), 1);
  assert.ok(await val("SELECT ran_at FROM mr_jobs WHERE name='import:sqlite'"));
  assert.equal(await val("SELECT ran_at FROM mr_jobs WHERE name='migrate:flow-v2'"), "2025-06-01 00:00:00", "not moved again");
  // New rows carry on after the copied ids.
  assert.equal((await run("INSERT INTO companies (name) VALUES ('After')")).id, 4);
  assert.ok(fs.readFileSync(file).equals(bytes), "the SQLite file is left as it was");
  // A restart does not copy again.
  await run("DELETE FROM mr_items WHERE id=22");
  await closeDb();
  assert.equal(await val("SELECT COUNT(*) FROM mr_items"), 1);
});

test("import: skipped when MySQL already has users, or there is no SQLite file, or it is turned off", async (t) => {
  const file = path.join(TEST_DIR, "old2.db");
  oldSqlite(file);
  process.env.MR_SQLITE_FILE = file;
  t.after(() => { process.env.MR_IMPORT_SQLITE = "0"; delete process.env.MR_SQLITE_FILE; });
  process.env.MR_IMPORT_SQLITE = "0";
  await freshDb("import-off");
  assert.equal(await val("SELECT COUNT(*) FROM users WHERE email='old@x.local'"), 0, "turned off: the demo data instead");
  process.env.MR_IMPORT_SQLITE = "1";
  await closeDb(); // users exist now: never copies over them
  assert.equal(await val("SELECT COUNT(*) FROM users WHERE email='old@x.local'"), 0);
  process.env.MR_SQLITE_FILE = path.join(TEST_DIR, "missing.db");
  await freshDb("import-missing");
  assert.equal(await val("SELECT COUNT(*) FROM users"), 6, "no file: the demo data");
});

test("import: a broken copy is undone completely, and tried again on the next start", async (t) => {
  const file = path.join(TEST_DIR, "bad.db");
  oldSqlite(file);
  const bad = new DatabaseSync(file);
  // A NULL company name (SQLite let it in when the column had no NOT NULL): MySQL refuses it.
  bad.exec("DROP TABLE companies; CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT, is_construction INTEGER, active INTEGER); INSERT INTO companies VALUES (3, 'OldCo', 1, 1), (4, NULL, 1, 1)");
  bad.close();
  process.env.MR_IMPORT_SQLITE = "1";
  process.env.MR_SQLITE_FILE = file;
  t.after(() => { process.env.MR_IMPORT_SQLITE = "0"; delete process.env.MR_SQLITE_FILE; });
  const name = await freshDb("import-bad");
  await assert.rejects(val("SELECT COUNT(*) FROM users"));
  assert.deepEqual(await queryDb(name, "SELECT COUNT(*) n FROM users"), [{ n: 0 }], "nothing half-copied");
  const fix = new DatabaseSync(file);
  fix.exec("UPDATE companies SET name='Fixed' WHERE id=4");
  fix.close();
  assert.equal(await val("SELECT COUNT(*) FROM users"), 2, "the next request tries again");
});

// ---------- backups ----------
test("backup: a gzipped SQL dump that loads into an empty database as an exact copy", async () => {
  await freshDb("backup");
  await run("UPDATE companies SET name=? WHERE name='TAJ ALSULTAN'", "Taj 'quoted' \\ عربي");
  const sql = zlib.gunzipSync(await sqlDump()).toString("utf8");
  assert.match(sql, /CREATE TABLE `users`/);
  assert.match(sql, /SET FOREIGN_KEY_CHECKS=0;/);
  const copy = await extraDb("restore");
  for (const stmt of sql.split(/;\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("--"))) await queryDb(copy, stmt);
  for (const t of ["users", "companies", "mr_sites", "mr_settings", "mr_items", "mr_stock_ledger", "user_pages", "mr_jobs"]) {
    const a = (await all(`SELECT * FROM \`${t}\``)).map((r) => ({ ...r }));
    const b = (await queryDb(copy, `SELECT * FROM \`${t}\``)).map((r) => ({ ...r }));
    assert.deepEqual(b, a, t);
  }
});

test("backup: one file a day, the last 14 kept", async () => {
  const dir = path.join(TEST_DIR, "backups");
  fs.mkdirSync(dir, { recursive: true });
  for (let d = 1; d <= 20; d++) fs.writeFileSync(path.join(dir, `mr-2020-01-${String(d).padStart(2, "0")}.sql.gz`), "x");
  fs.writeFileSync(path.join(dir, "keep-me.txt"), "x");
  const name = await dailyBackup();
  assert.match(String(name), /^mr-\d{4}-\d{2}-\d{2}\.sql\.gz$/);
  assert.equal(await dailyBackup(), null, "today's exists");
  const files = fs.readdirSync(dir).sort();
  assert.equal(files.filter((f) => f.endsWith(".sql.gz")).length, 14);
  assert.ok(files.includes(name!) && files.includes("keep-me.txt") && !files.includes("mr-2020-01-01.sql.gz"));
  assert.ok(zlib.gunzipSync(fs.readFileSync(path.join(dir, name!))).toString().includes("CREATE TABLE"));
});

// ---------- one-off moves ----------
test("migrations: flow v2 moves old-flow records once (stock check first, request-only POs ready to send, Accounts page)", async () => {
  await freshDb("flow-v2-old");
  const cid = await madar();
  const site = Number(await val("SELECT id FROM mr_sites WHERE company_id=? AND code='JVC'", cid));
  const sup = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? ORDER BY id LIMIT 1", cid));
  const eng = await uid("engineer@demo.local"), test = await uid("shahariyaschatheri10@gmail.com"), acc = await uid("accounts@demo.local");
  const rid = (await run(
    "INSERT INTO mr_requests (company_id, number, site_id, required_by, is_draft, requested_by, created_at, submitted_at) VALUES (?,?,?,?,0,?,?,?)",
    cid, "MRF-OLD-0001", site, "2026-01-01 09:00", eng, "2025-12-01 08:00", "2025-12-01 08:00")).id;
  const line = async (no: number, status: string, approvedQty: number | null, approvedBy: number | null, checkedAt: string | null) =>
    (await run(`INSERT INTO mr_request_lines (request_id, line_no, description, unit, qty, est_price, status, approved_qty, approved_by, approved_at, stock_checked_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`, rid, no, `Item ${no}`, "bag", 5, 10, status, approvedQty, approvedBy, approvedBy ? "2025-12-02 08:00" : null, checkedAt)).id;
  // Old flow: waiting for the first approval, never stock-checked (a half-filled approval is cleared too).
  const oldWait = await line(1, "pending_approval", 2, test, null);
  // New flow: stock-checked, waiting for the approval to buy: must stay.
  const newWait = await line(2, "pending_approval", 5, null, "2025-12-02 09:00");
  const toBuy = await line(3, "to_buy", 5, test, "2025-12-02 09:00");
  const stockCheck = await line(4, "approved_stock_check", 5, test, null);
  const po = async (number: string, status: string) =>
    (await run("INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, created_by, created_at) VALUES (?,?,?,?,?,?,?)", cid, number, site, sup, status, test, "x")).id;
  const poLine = async (poId: number, reqLine: number | null) =>
    await run("INSERT INTO mr_po_lines (po_id, request_line_id, description, unit, qty, unit_price) VALUES (?,?,?,?,?,?)", poId, reqLine, "x", "bag", 1, 1);
  const reqOnly = await po("LPO-OLD-1", "pending_approval");
  await poLine(reqOnly, toBuy);
  const withDirect = await po("LPO-OLD-2", "pending_approval");
  await poLine(withDirect, toBuy);
  await poLine(withDirect, null);
  const draftPo = await po("LPO-OLD-3", "draft");
  await poLine(draftPo, toBuy);
  // Accounts people lost the page (it did not exist), and another user has the role in a second company.
  await run("DELETE FROM user_pages WHERE page='accounts'");
  await run("INSERT INTO mr_roles (company_id, user_id, role, created_at) VALUES (?,?,?,?)", Number(await val("SELECT id FROM companies WHERE name='AL MANKHOOL'")), eng, "accounts", "x");
  await run("DELETE FROM mr_jobs WHERE name='migrate:flow-v2'");
  const mails = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));

  await closeDb(); // the next query opens the database again and migrates
  const st = async (id: number) => (await one<any>("SELECT status, approved_qty, approved_by, approved_at, stock_checked_at FROM mr_request_lines WHERE id=?", id))!;
  assert.deepEqual({ ...await st(oldWait) }, { status: "approved_stock_check", approved_qty: 5, approved_by: null, approved_at: null, stock_checked_at: null });
  assert.equal((await st(newWait)).status, "pending_approval", "already stock-checked: still waits for the approval to buy");
  assert.equal((await st(newWait)).approved_qty, 5);
  assert.equal((await st(toBuy)).status, "to_buy");
  assert.equal((await st(stockCheck)).status, "approved_stock_check");
  const poStatus = async (id: number) => await val("SELECT status FROM mr_pos WHERE id=?", id);
  assert.equal(await poStatus(reqOnly), "approved", "request lines were already approved to buy: ready to send");
  assert.equal(await poStatus(withDirect), "pending_approval", "a directly bought line keeps its one approval");
  assert.equal(await poStatus(draftPo), "draft");
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log")), mails, "nobody is emailed by the move");
  assert.deepEqual((await all("SELECT user_id FROM user_pages WHERE page='accounts' ORDER BY user_id")).map((p) => p.user_id), [eng, acc].sort((a, b) => a - b));
  assert.ok(await val("SELECT ran_at FROM mr_jobs WHERE name='migrate:flow-v2'"), "the flag is back");

  // Once only: records that look old again are left alone on the next open.
  await run("UPDATE mr_request_lines SET status='pending_approval' WHERE id=?", oldWait);
  await run("UPDATE mr_pos SET status='pending_approval' WHERE id=?", reqOnly);
  await closeDb();
  assert.equal((await st(oldWait)).status, "pending_approval");
  assert.equal(await poStatus(reqOnly), "pending_approval");
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_jobs WHERE name='migrate:flow-v2'")), 1);
});


test("migrate:raise-page: everyone who could raise requests keeps the Raise requests tick; runs once", async () => {
  await freshDb();
  assert.ok(await val("SELECT 1 FROM mr_jobs WHERE name='migrate:raise-page'"));
  const ticked = new Set((await all<any>("SELECT u.email FROM user_pages p JOIN users u ON u.id=p.user_id WHERE p.page='new_request'")).map((r) => r.email));
  assert.ok(ticked.has("engineer@demo.local") && ticked.has("store@demo.local"));
});
