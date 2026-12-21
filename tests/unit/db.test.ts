import { freshDb, TEST_DIR } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { all, one, run, val, tx, db, resetDb, hashPassword, checkPassword, setupCompany, DEFAULT_SITES } from "../../lib/db";
import { ROLE_PAGES } from "../../lib/shared";

const madar = () => Number(val("SELECT id FROM companies WHERE name='Madar Alwadi'"));
const uid = (email: string) => Number(val("SELECT id FROM users WHERE email=?", email));

// ---------- seed ----------
test("seed: six demo users, only Test is admin, all active with construction access", () => {
  const users = all("SELECT name, email, is_admin, active, has_construction FROM users ORDER BY id");
  assert.deepEqual(users.map((u) => u.email), [
    "shahariyaschatheri10@gmail.com", "engineer@demo.local", "store@demo.local",
    "coordinator@demo.local", "purchase@demo.local", "accounts@demo.local",
  ]);
  assert.deepEqual(users.filter((u) => u.is_admin).map((u) => u.name), ["Test"]);
  assert.ok(users.every((u) => u.active === 1 && u.has_construction === 1));
});

test("seed: every user's password is test@1234 (no MR_SEED_PASSWORD set)", () => {
  for (const u of all<{ password_hash: string }>("SELECT password_hash FROM users")) {
    assert.match(u.password_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.ok(checkPassword("test@1234", u.password_hash));
  }
});

test("seed: three companies, each with the four default stores and default settings", () => {
  const cos = all<{ id: number; name: string; is_construction: number; active: number }>("SELECT * FROM companies ORDER BY id");
  assert.deepEqual(cos.map((c) => c.name), ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"]);
  for (const c of cos) {
    assert.equal(c.is_construction, 1);
    assert.equal(c.active, 1);
    const sites = all("SELECT code, name, kind, store_name, active, radius_m FROM mr_sites WHERE company_id=? ORDER BY id", c.id);
    assert.deepEqual(sites.map((s) => [s.code, s.name, s.kind, s.store_name]), DEFAULT_SITES.map((s) => [s.code, s.name, s.kind, s.store]));
    assert.ok(sites.every((s) => s.active === 1 && s.radius_m === 300));
    const settings = Object.fromEntries(all("SELECT key, value FROM mr_settings WHERE company_id=?", c.id).map((r) => [r.key, r.value]));
    assert.deepEqual(settings, {
      stale_days: "7", vat_rate: "5", allow_self_approve: "0", report_to: "", new_request_cc: "",
      signer_title: "Purchase Officer", default_contact: "", tool_approval_threshold: "0",
    });
  }
});

test("seed: roles are the same in every company; the engineer has none", () => {
  for (const c of all<{ id: number }>("SELECT id FROM companies")) {
    const roles = all("SELECT u.email, r.role, r.site_id FROM mr_roles r JOIN users u ON u.id=r.user_id WHERE r.company_id=? ORDER BY r.id", c.id);
    assert.deepEqual(roles.map((r) => `${r.email}:${r.role}`), [
      "shahariyaschatheri10@gmail.com:request_approver", "shahariyaschatheri10@gmail.com:settings",
      "store@demo.local:store_keeper", "coordinator@demo.local:coordinator",
      "purchase@demo.local:purchase_approver", "accounts@demo.local:accounts",
    ]);
    assert.ok(roles.every((r) => r.site_id === null));
  }
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_roles WHERE user_id=?", uid("engineer@demo.local"))), 0);
});

test("seed: page access is ticked from each user's roles (fresh database backfills pages)", () => {
  const pages = (email: string) => all<{ page: string }>("SELECT page FROM user_pages WHERE user_id=? ORDER BY page", uid(email)).map((p) => p.page);
  const want = (...roles: string[]) => [...new Set(roles.flatMap((r) => ROLE_PAGES[r]))].sort();
  assert.deepEqual(pages("shahariyaschatheri10@gmail.com"), want("request_approver", "settings"));
  assert.deepEqual(pages("store@demo.local"), want("store_keeper"));
  assert.deepEqual(pages("coordinator@demo.local"), want("coordinator"));
  assert.deepEqual(pages("purchase@demo.local"), want("purchase_approver"));
  assert.deepEqual(pages("accounts@demo.local"), want("accounts"));
  assert.deepEqual(pages("engineer@demo.local"), []);
});

test("seed: suppliers per company", () => {
  const sup = (name: string) => all<{ name: string }>("SELECT s.name FROM co_suppliers s JOIN companies c ON c.id=s.company_id WHERE c.name=? ORDER BY s.id", name).map((s) => s.name);
  assert.deepEqual(sup("Madar Alwadi"), ["Al Noor Building Materials LLC", "Gulf Steel Trading"]);
  assert.deepEqual(sup("AL MANKHOOL"), ["Emirates Tools & Hardware", "Al Noor Building Materials LLC"]);
  assert.deepEqual(sup("TAJ ALSULTAN"), []);
});

test("seed: Madar items, the tool flag, and opening stock at JVC", () => {
  const items = all("SELECT name, unit, category, reorder_level, is_tool, hidden FROM mr_items WHERE company_id=? ORDER BY id", madar());
  assert.deepEqual(items.map((i) => [i.name, i.unit, i.category, i.reorder_level, i.is_tool, i.hidden]), [
    ["Cement OPC 50kg", "bag", "Cement", 20, 0, 0],
    ["Steel rebar 12mm", "ton", "Steel", 2, 0, 0],
    ["Plywood 18mm", "sheet", "Timber", 10, 0, 0],
    ["Concrete vibrator", "pcs", "Tools", 0, 1, 0],
  ]);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_items WHERE company_id<>?", madar())), 0);
  const led = all(
    `SELECT i.name, s.code, l.movement, l.qty, l.reason FROM mr_stock_ledger l JOIN mr_items i ON i.id=l.item_id JOIN mr_sites s ON s.id=l.site_id ORDER BY l.id`);
  assert.deepEqual(led.map((l) => [l.name, l.code, l.movement, l.qty]), [
    ["Cement OPC 50kg", "JVC", "opening", 120],
    ["Steel rebar 12mm", "JVC", "opening", 5],
    ["Concrete vibrator", "JVC", "opening", 2],
  ]);
  assert.ok(led.every((l) => l.reason === "Opening stock (seed)"));
});

test("seed: email settings row exists, on, with the default sender name", () => {
  const e = one("SELECT * FROM app_email_settings")!;
  assert.equal(e.id, 1);
  assert.equal(e.enabled, 1);
  assert.equal(e.from_name, "Material Requests");
  assert.equal(Number(val("SELECT COUNT(*) FROM app_email_settings")), 1);
});

// ---------- all / one / run / val ----------
test("all: plain objects (not null-prototype) in query order; empty array when nothing matches", () => {
  const rows = all("SELECT id, name FROM companies ORDER BY id");
  assert.equal(rows.length, 3);
  assert.equal(Object.getPrototypeOf(rows[0]), Object.prototype);
  assert.deepEqual(all("SELECT * FROM companies WHERE id=?", -1), []);
});

test("one: first row as a plain object, undefined when none", () => {
  const r = one<{ name: string }>("SELECT name FROM companies WHERE id=?", madar());
  assert.deepEqual(r, { name: "Madar Alwadi" });
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  assert.equal(one("SELECT * FROM companies WHERE id=?", -1), undefined);
});

test("val: first column of the first row, undefined when none", () => {
  assert.equal(val("SELECT name, id FROM companies WHERE id=?", madar()), "Madar Alwadi");
  assert.equal(val("SELECT COUNT(*) FROM companies"), 3);
  assert.equal(val("SELECT name FROM companies WHERE id=?", -1), undefined);
  assert.equal(val("SELECT NULL"), null);
});

test("run: returns the new row id and the number of rows changed", () => {
  const r = run("INSERT INTO mr_sequences (key, value) VALUES (?, ?)", "T-RUN", 1);
  assert.equal(typeof r.id, "number");
  assert.equal(r.changes, 1);
  run("INSERT INTO mr_sequences (key, value) VALUES (?, ?)", "T-RUN2", 1);
  const u = run("UPDATE mr_sequences SET value=value+1 WHERE key LIKE 'T-RUN%'");
  assert.equal(u.changes, 2);
  assert.equal(run("DELETE FROM mr_sequences WHERE key='nope'").changes, 0);
});

test("parameters: positional ? values bind in order (no SQL injection through values)", () => {
  assert.equal(val("SELECT COUNT(*) FROM companies WHERE name=?", "x' OR '1'='1"), 0);
});

// ---------- tx ----------
test("tx: commits and returns fn's value", () => {
  const r = tx(() => {
    run("INSERT INTO mr_sequences (key, value) VALUES ('T-TX-OK', 7)");
    return 42;
  });
  assert.equal(r, 42);
  assert.equal(val("SELECT value FROM mr_sequences WHERE key='T-TX-OK'"), 7);
});

test("tx: a throw rolls everything back and the error passes through", () => {
  const err = new Error("boom");
  assert.throws(() => tx(() => {
    run("INSERT INTO mr_sequences (key, value) VALUES ('T-TX-BAD', 1)");
    throw err;
  }), (e) => e === err);
  assert.equal(val("SELECT value FROM mr_sequences WHERE key='T-TX-BAD'"), undefined);
  // The connection is usable again (no open transaction left behind).
  assert.equal(tx(() => 1), 1);
  assert.equal(db().isTransaction, false);
});

test("tx: nested calls join the outer transaction; an inner throw undoes the outer work too", () => {
  assert.throws(() => tx(() => {
    run("INSERT INTO mr_sequences (key, value) VALUES ('T-NEST-OUT', 1)");
    tx(() => {
      run("INSERT INTO mr_sequences (key, value) VALUES ('T-NEST-IN', 1)");
      throw new Error("inner");
    });
  }), /inner/);
  assert.equal(val("SELECT COUNT(*) FROM mr_sequences WHERE key LIKE 'T-NEST%'"), 0);
  // Nested success commits together with the outer one.
  tx(() => {
    run("INSERT INTO mr_sequences (key, value) VALUES ('T-NEST-A', 1)");
    tx(() => run("INSERT INTO mr_sequences (key, value) VALUES ('T-NEST-B', 1)"));
    assert.equal(db().isTransaction, true);
  });
  assert.equal(val("SELECT COUNT(*) FROM mr_sequences WHERE key LIKE 'T-NEST%'"), 2);
  assert.equal(db().isTransaction, false);
});

test("tx: an inner throw caught inside the outer fn keeps the inner rows (no savepoints)", () => {
  // Documented behaviour of "nested calls join the outer one": there is no partial rollback.
  tx(() => {
    try {
      tx(() => {
        run("INSERT INTO mr_sequences (key, value) VALUES ('T-CAUGHT', 1)");
        throw new Error("x");
      });
    } catch {}
  });
  assert.equal(val("SELECT value FROM mr_sequences WHERE key='T-CAUGHT'"), 1);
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
test("setupCompany: a new company gets the four stores and default settings; running again changes nothing", () => {
  const cid = run("INSERT INTO companies (name) VALUES ('Setup Co')").id;
  setupCompany(db(), cid);
  assert.deepEqual(all("SELECT code FROM mr_sites WHERE company_id=? ORDER BY id", cid).map((s) => s.code), ["JVC", "AYL", "PPL", "AWS"]);
  run("UPDATE mr_settings SET value='12' WHERE company_id=? AND key='stale_days'", cid);
  setupCompany(db(), cid);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_sites WHERE company_id=?", cid)), 4);
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_settings WHERE company_id=?", cid)), 8);
  assert.equal(val("SELECT value FROM mr_settings WHERE company_id=? AND key='stale_days'", cid), "12", "existing value kept");
});

test("setupCompany: a company that already has stores gets no new ones, but missing settings are filled in", () => {
  const cid = run("INSERT INTO companies (name) VALUES ('Has Store Co')").id;
  run("INSERT INTO mr_sites (company_id, code, name, store_name) VALUES (?, 'X1', 'Own site', 'Own store')", cid);
  setupCompany(db(), cid);
  assert.deepEqual(all("SELECT code FROM mr_sites WHERE company_id=?", cid).map((s) => s.code), ["X1"]);
  assert.equal(val("SELECT value FROM mr_settings WHERE company_id=? AND key='vat_rate'", cid), "5");
});

test("DEFAULT_SITES: four stores with unique codes", () => {
  assert.equal(DEFAULT_SITES.length, 4);
  assert.equal(new Set(DEFAULT_SITES.map((s) => s.code)).size, 4);
  assert.deepEqual(DEFAULT_SITES.map((s) => s.kind), ["project", "building", "building", "yard"]);
});

// ---------- migrations ----------
test("migrations: opening the same database again is safe and does not re-seed", async () => {
  await freshDb("reopen");
  const before = { users: val("SELECT COUNT(*) FROM users"), sites: val("SELECT COUNT(*) FROM mr_sites"), pages: val("SELECT COUNT(*) FROM user_pages") };
  run("DELETE FROM user_pages WHERE user_id=?", uid("store@demo.local")); // the admin unticked pages
  resetDb();
  const again = { users: val("SELECT COUNT(*) FROM users"), sites: val("SELECT COUNT(*) FROM mr_sites") };
  assert.deepEqual(again, { users: before.users, sites: before.sites });
  // Pages are only backfilled when the table is first made, so an untick survives a restart.
  assert.equal(Number(val("SELECT COUNT(*) FROM user_pages WHERE user_id=?", uid("store@demo.local"))), 0);
  resetDb();
  assert.equal(val("SELECT COUNT(*) FROM users"), before.users);
});

test("migrations: an old database is upgraded (columns added, PO lines rebuilt, tools flagged, pages backfilled)", async () => {
  await freshDb("old-schema");
  const file = path.join(TEST_DIR, "old-schema.db");
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, has_construction INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    INSERT INTO users VALUES (1, 'Old', 'old@x.local', 'scrypt$aa$bb', 0, 1, 1, '2025-01-01 00:00:00');
    CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT NOT NULL, is_construction INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO companies VALUES (1, 'OldCo', 1, 1);
    CREATE TABLE mr_roles (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, user_id INTEGER NOT NULL, role TEXT NOT NULL, site_id INTEGER, created_at TEXT NOT NULL);
    INSERT INTO mr_roles VALUES (1, 1, 1, 'store_keeper', NULL, '2025-01-01');
    CREATE TABLE mr_items (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL,
      category TEXT, reorder_level REAL NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    INSERT INTO mr_items VALUES (1, 1, 'Drill', 'pcs', 'Power Tools', 0, 0, 'x'), (2, 1, 'Sand', 'bag', 'Aggregates', 0, 0, 'x'),
      (3, 1, 'Ladder', 'pcs', NULL, 0, 0, 'x'), (4, 1, 'Crane', 'pcs', 'Heavy equipment', 0, 0, 'x');
    CREATE TABLE mr_requests (id INTEGER PRIMARY KEY, type TEXT NOT NULL DEFAULT 'material');
    INSERT INTO mr_requests VALUES (1, 'tool'), (2, 'material');
    CREATE TABLE mr_request_lines (id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL, item_id INTEGER, overdue_alert_sent TEXT,
      qty REAL NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'draft', approved_qty REAL, approved_by INTEGER, approved_at TEXT, stock_checked_at TEXT);
    INSERT INTO mr_request_lines (id, request_id, item_id, overdue_alert_sent, qty, status) VALUES (1, 1, 3, '2025-02-01', 1, 'issued'), (2, 2, 2, NULL, 4, 'pending_approval');
    CREATE TABLE mr_po_lines (id INTEGER PRIMARY KEY, po_id INTEGER NOT NULL, request_line_id INTEGER NOT NULL,
      description TEXT NOT NULL, unit TEXT NOT NULL, qty REAL NOT NULL, unit_price REAL NOT NULL, received_qty REAL NOT NULL DEFAULT 0);
    INSERT INTO mr_po_lines VALUES (5, 9, 1, 'Ladder', 'pcs', 1, 100, 0);
  `);
  old.close();

  // First open: migrate + backfill; seed skipped because users exist.
  assert.equal(val("SELECT COUNT(*) FROM users"), 1);
  assert.equal(val("SELECT COUNT(*) FROM companies"), 1);
  const cols = (t: string) => all<{ name: string; notnull: number }>(`PRAGMA table_info(${t})`);
  const names = (t: string) => cols(t).map((c) => c.name);
  // PO lines rebuilt: item_id/has_expiry added, request_line_id no longer required, old row kept.
  assert.ok(names("mr_po_lines").includes("item_id"));
  assert.equal(cols("mr_po_lines").find((c) => c.name === "request_line_id")!.notnull, 0);
  assert.deepEqual({ ...one("SELECT id, po_id, request_line_id, description, qty, unit_price, item_id, has_expiry FROM mr_po_lines")! },
    { id: 5, po_id: 9, request_line_id: 1, description: "Ladder", qty: 1, unit_price: 100, item_id: null, has_expiry: 0 });
  // Tools: by category (tool/equipment, any case) or used on a tool request.
  assert.deepEqual(all("SELECT name, is_tool FROM mr_items ORDER BY id").map((i) => [i.name, i.is_tool]),
    [["Drill", 1], ["Sand", 0], ["Ladder", 1], ["Crane", 1]]);
  assert.ok(names("mr_items").includes("low_alert_at"));
  // Old one-off overdue alert = stage 2.
  assert.deepEqual(all("SELECT id, overdue_stage FROM mr_request_lines ORDER BY id").map((l) => [l.id, l.overdue_stage]), [[1, 2], [2, 0]]);
  for (const c of ["approval_sent_at", "approval_reminded_at", "approval_escalated_at", "ready_since", "ready_reminded_at"]) assert.ok(names("mr_requests").includes(c), c);
  for (const c of ["to_buy_at", "to_buy_reminded_at"]) assert.ok(names("mr_request_lines").includes(c), c);
  for (const c of ["from_name", "reply_to", "attachments"]) assert.ok(names("mr_mail_log").includes(c), c);
  for (const c of ["trade_licence", "categories"]) assert.ok(names("co_suppliers").includes(c), c);
  for (const c of ["lat", "lng", "radius_m"]) assert.ok(names("mr_sites").includes(c), c);
  assert.ok(names("mr_grns").includes("gps_check"));
  assert.ok(names("mr_grn_lines").includes("expiry_alert_sent"));
  for (const t of ["mr_gins", "mr_gin_lines", "mr_jobs", "user_pages", "app_email_settings"]) {
    assert.equal(val("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", t), 1, t);
  }
  // Old flow (approval before the stock check): the line waiting for that first approval goes to the stock check.
  assert.deepEqual(all("SELECT id, status, approved_qty FROM mr_request_lines ORDER BY id").map((l) => [l.id, l.status, l.approved_qty]),
    [[1, "issued", null], [2, "approved_stock_check", 4]]);
  assert.equal(val("SELECT COUNT(*) FROM mr_jobs WHERE key='migrate:flow-v2'"), 1);
  for (const t of ["mr_po_docs"]) assert.equal(val("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", t), 1, t);
  assert.ok(names("mr_pos").includes("proforma_at"));
  // Pages backfilled from the old role.
  assert.deepEqual(all("SELECT page FROM user_pages WHERE user_id=1 ORDER BY page").map((p) => p.page), [...ROLE_PAGES.store_keeper].sort());
  assert.equal(val("PRAGMA foreign_keys"), 1);

  // Second open: nothing changes, stage not re-applied.
  run("UPDATE mr_request_lines SET overdue_stage=0 WHERE id=1");
  resetDb();
  assert.equal(val("SELECT overdue_stage FROM mr_request_lines WHERE id=1"), 0);
  assert.equal(val("SELECT COUNT(*) FROM mr_po_lines"), 1);
  assert.equal(val("SELECT COUNT(*) FROM user_pages WHERE user_id=1"), ROLE_PAGES.store_keeper.length);
});

test("migrations: a new database gets the new tables, columns and indexes, and is marked as on the new flow", async () => {
  await freshDb("flow-v2-new");
  assert.ok(val("SELECT ran_at FROM mr_jobs WHERE key='migrate:flow-v2'"));
  assert.equal(val("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='mr_po_docs'"), 1);
  for (const ix of ["ix_po_docs", "ix_hist_co", "ix_ledger_co"]) assert.equal(val("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?", ix), 1, ix);
  assert.ok(all<{ name: string }>("PRAGMA table_info(mr_pos)").some((c) => c.name === "proforma_at"));
  const docCols = all<{ name: string; dflt_value: string | null }>("PRAGMA table_info(mr_po_docs)");
  assert.deepEqual(docCols.map((c) => c.name), ["id", "company_id", "po_id", "kind", "file", "original_name", "doc_ref", "amount", "notes", "uploaded_by", "uploaded_at"]);
  assert.equal(docCols.find((c) => c.name === "kind")!.dflt_value, "'proforma'");
  // The seeded Accounts user can open the Accounts page.
  assert.ok(ROLE_PAGES.accounts.includes("accounts"));
  assert.equal(val("SELECT COUNT(*) FROM user_pages WHERE user_id=? AND page='accounts'", uid("accounts@demo.local")), 1);
});

test("migrations: flow v2 moves old-flow records once (stock check first, request-only POs ready to send, Accounts page)", async () => {
  await freshDb("flow-v2-old");
  const cid = madar();
  const site = Number(val("SELECT id FROM mr_sites WHERE company_id=? AND code='JVC'", cid));
  const sup = Number(val("SELECT id FROM co_suppliers WHERE company_id=? ORDER BY id LIMIT 1", cid));
  const eng = uid("engineer@demo.local"), test = uid("shahariyaschatheri10@gmail.com"), acc = uid("accounts@demo.local");
  const rid = run(
    "INSERT INTO mr_requests (company_id, number, site_id, required_by, is_draft, requested_by, created_at, submitted_at) VALUES (?,?,?,?,0,?,?,?)",
    cid, "MRF-OLD-0001", site, "2026-01-01 09:00", eng, "2025-12-01 08:00", "2025-12-01 08:00").id;
  const line = (no: number, status: string, approvedQty: number | null, approvedBy: number | null, checkedAt: string | null) =>
    run(`INSERT INTO mr_request_lines (request_id, line_no, description, unit, qty, est_price, status, approved_qty, approved_by, approved_at, stock_checked_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`, rid, no, `Item ${no}`, "bag", 5, 10, status, approvedQty, approvedBy, approvedBy ? "2025-12-02 08:00" : null, checkedAt).id;
  // Old flow: waiting for the first approval, never stock-checked (a half-filled approval is cleared too).
  const oldWait = line(1, "pending_approval", 2, test, null);
  // New flow: stock-checked, waiting for the approval to buy: must stay.
  const newWait = line(2, "pending_approval", 5, null, "2025-12-02 09:00");
  const toBuy = line(3, "to_buy", 5, test, "2025-12-02 09:00");
  const stockCheck = line(4, "approved_stock_check", 5, test, null);
  const po = (number: string, status: string) =>
    run("INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, created_by, created_at) VALUES (?,?,?,?,?,?,?)", cid, number, site, sup, status, test, "x").id;
  const poLine = (poId: number, reqLine: number | null) =>
    run("INSERT INTO mr_po_lines (po_id, request_line_id, description, unit, qty, unit_price) VALUES (?,?,?,?,?,?)", poId, reqLine, "x", "bag", 1, 1);
  const reqOnly = po("LPO-OLD-1", "pending_approval");
  poLine(reqOnly, toBuy);
  const withDirect = po("LPO-OLD-2", "pending_approval");
  poLine(withDirect, toBuy);
  poLine(withDirect, null);
  const draftPo = po("LPO-OLD-3", "draft");
  poLine(draftPo, toBuy);
  // Accounts people lost the page (it did not exist), and another user has the role in a second company.
  run("DELETE FROM user_pages WHERE page='accounts'");
  run("INSERT INTO mr_roles (company_id, user_id, role, created_at) VALUES (?,?,?,?)", Number(val("SELECT id FROM companies WHERE name='AL MANKHOOL'")), eng, "accounts", "x");
  run("DELETE FROM mr_jobs WHERE key='migrate:flow-v2'");
  const mails = Number(val("SELECT COUNT(*) FROM mr_mail_log"));

  resetDb(); // the next query opens the database again and migrates
  const st = (id: number) => one<any>("SELECT status, approved_qty, approved_by, approved_at, stock_checked_at FROM mr_request_lines WHERE id=?", id)!;
  assert.deepEqual({ ...st(oldWait) }, { status: "approved_stock_check", approved_qty: 5, approved_by: null, approved_at: null, stock_checked_at: null });
  assert.equal(st(newWait).status, "pending_approval", "already stock-checked: still waits for the approval to buy");
  assert.equal(st(newWait).approved_qty, 5);
  assert.equal(st(toBuy).status, "to_buy");
  assert.equal(st(stockCheck).status, "approved_stock_check");
  const poStatus = (id: number) => val("SELECT status FROM mr_pos WHERE id=?", id);
  assert.equal(poStatus(reqOnly), "approved", "request lines were already approved to buy: ready to send");
  assert.equal(poStatus(withDirect), "pending_approval", "a directly bought line keeps its one approval");
  assert.equal(poStatus(draftPo), "draft");
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_mail_log")), mails, "nobody is emailed by the move");
  assert.deepEqual(all("SELECT user_id FROM user_pages WHERE page='accounts' ORDER BY user_id").map((p) => p.user_id), [eng, acc].sort((a, b) => a - b));
  assert.ok(val("SELECT ran_at FROM mr_jobs WHERE key='migrate:flow-v2'"), "the flag is back");

  // Once only: records that look old again are left alone on the next open.
  run("UPDATE mr_request_lines SET status='pending_approval' WHERE id=?", oldWait);
  run("UPDATE mr_pos SET status='pending_approval' WHERE id=?", reqOnly);
  resetDb();
  assert.equal(st(oldWait).status, "pending_approval");
  assert.equal(poStatus(reqOnly), "pending_approval");
  assert.equal(Number(val("SELECT COUNT(*) FROM mr_jobs WHERE key='migrate:flow-v2'")), 1);
});

test("pragmas: WAL journal, foreign keys on", async () => {
  await freshDb();
  assert.equal(val("PRAGMA journal_mode"), "wal");
  assert.equal(val("PRAGMA foreign_keys"), 1);
  assert.throws(() => run("INSERT INTO mr_zones (site_id, name) VALUES (-5, 'x')"), /FOREIGN KEY/);
});
