import mysql from "mysql2/promise";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { daysFromToday, now } from "./time";
import { ROLE_PAGES } from "./shared";
import { SCHEMA } from "./schema";
import { USUAL_FLOORS, floorIn } from "./floor-names";

// Uploaded files (photos, proforma invoices) and backups stay on disk; all records are in MySQL.
export const DATA_DIR = process.env.MR_DATA_DIR || path.join(process.cwd(), "data");
export const UPLOAD_DIR = path.join(DATA_DIR, "uploads");

export type Row = Record<string, any>;
export type Param = string | number | bigint | boolean | null | undefined | Buffer;

/**
 * MySQL / MariaDB connection settings, from the environment:
 * DATABASE_URL (mysql://user:pass@host:3306/name), or DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD
 * (what Hostinger's "set up a database for the website" writes). On Hostinger the app connects to 127.0.0.1.
 */
function settings(): mysql.PoolOptions {
  const common: mysql.PoolOptions = {
    charset: "utf8mb4_bin",
    dateStrings: true, // dates are kept as ISO text, as before
    decimalNumbers: true, // SUM() of whole numbers comes back as a number, not a string
    timezone: "Z",
    flags: ["FOUND_ROWS"], // "changes" counts the rows matched, as SQLite did, not only those whose values changed
    connectionLimit: Number(process.env.DB_POOL || 8),
    waitForConnections: true,
  };
  // "localhost" can resolve to IPv6 (::1), which the database user may not be allowed from: use 127.0.0.1.
  const host = (h: string) => (!h || h === "localhost" ? "127.0.0.1" : h);
  const url = process.env.DATABASE_URL;
  if (url && /^mysql:\/\//.test(url)) {
    const u = new URL(url);
    return {
      ...common,
      host: host(u.hostname), port: Number(u.port || 3306),
      user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.slice(1)),
    };
  }
  return {
    ...common,
    host: host(process.env.DB_HOST || ""),
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "",
  };
}

type State = { pool?: mysql.Pool; ready?: Promise<void> };
const g = globalThis as unknown as { __mr?: State };
const state = (): State => (g.__mr ??= {});

/** The connection of the transaction we are inside, if any (so every query in tx() uses it). */
type TxStore = { c: mysql.PoolConnection; after: (() => unknown)[] };
const txConn = new AsyncLocalStorage<TxStore>();

/** Runs fn on its own, outside any transaction, and logs (never throws) its error. */
function detached(fn: () => unknown) {
  txConn.exit(() => {
    try {
      const r = fn();
      if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch((e) => console.error("[after save]", e));
    } catch (e) { console.error("[after save]", e); }
  });
}

/**
 * Background work (sending an email, a WhatsApp message, a phone notification) after the save it belongs to:
 * inside tx() it waits until the save is committed and the lock released, then runs on its own connections;
 * a save that fails drops it. Outside a transaction it starts now.
 */
export function afterCommit(fn: () => unknown): void {
  const st = txConn.getStore();
  if (st) st.after.push(fn);
  else detached(fn);
}

function pool(): mysql.Pool {
  const st = state();
  if (!st.pool) {
    st.pool = mysql.createPool(settings());
    // Same rules on every connection, whatever the server's defaults: strict values, no ONLY_FULL_GROUP_BY, UTC.
    st.pool.on("connection", (c) => {
      // The pool hands over its callback-style connection here: errors go to the callback, not a promise.
      (c as unknown as { query: (sql: string, cb: (err: unknown) => void) => void }).query("SET SESSION sql_mode='STRICT_TRANS_TABLES,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION', time_zone='+00:00'", () => {});
    });
  }
  return st.pool;
}

/** Tables, first-run import of the old SQLite file, demo data on an empty database and one-off moves: once per process. */
export function ready(): Promise<void> {
  const st = state();
  if (!st.ready) {
    st.ready = init().catch((e) => {
      st.ready = undefined; // try again on the next request (e.g. the database was not reachable yet)
      throw e;
    });
  }
  return st.ready;
}

async function init() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const p = pool();
  for (const sql of SCHEMA) await p.query(sql);
  await p.query("INSERT IGNORE INTO app_email_settings (id) VALUES (1)");
  await p.query("INSERT IGNORE INTO app_wa_settings (id) VALUES (1)");
  const { importSqlite } = await import("./import-sqlite");
  await importSqlite(p);
  const fresh = await seed(p);
  await addColumns(p);
  await migrateFlow(p);
  await migrateIssuePage(p);
  await migrateStrictPages(p);
  await migrateToolReturns(p);
  await migrateRaisePage(p);
  await clearOutboxOnce(p).catch((e) => console.error("[db] the Outbox was not cleared:", e)); // never a reason to keep the site closed
  await seedFloorsOnce(p).catch((e) => console.error("[db] the floors were not set up:", e));
  if (fresh) await backfillPages(p);
}

/** Close every connection and forget the setup (tests use this to switch databases; the cron job on shutdown). */
export async function closeDb() {
  const st = state();
  const p = st.pool;
  g.__mr = {};
  if (p) await p.end().catch(() => {});
}

const conn = (): mysql.Pool | mysql.PoolConnection => txConn.getStore()?.c ?? pool();

async function query(sql: string, p: Param[]): Promise<any> {
  await ready();
  // undefined, NaN and Infinity are NULL (SQLite did the same; the driver would write NaN as a column name).
  const [r] = await conn().query(sql, p.map((v) => (v === undefined || (typeof v === "number" && !Number.isFinite(v)) ? null : v)));
  return r;
}

export async function all<T = Row>(sql: string, ...p: Param[]): Promise<T[]> {
  return (await query(sql, p)) as T[];
}
export async function one<T = Row>(sql: string, ...p: Param[]): Promise<T | undefined> {
  const rows = (await query(sql, p)) as T[];
  return rows[0];
}
export async function run(sql: string, ...p: Param[]): Promise<{ id: number; changes: number }> {
  const r = (await query(sql, p)) as mysql.ResultSetHeader;
  return { id: Number(r.insertId), changes: Number(r.affectedRows) };
}
export async function val<T = any>(sql: string, ...p: Param[]): Promise<T | undefined> {
  const r = await one<Row>(sql, ...p);
  return r ? (Object.values(r)[0] as T) : undefined;
}

/** The write lock could not be had in time: nothing was saved. Shown to the person like a rule refusal. */
export class BusyError extends Error {}

/** True while inside tx(). */
export const inTx = () => !!txConn.getStore();

/**
 * Run fn in a transaction (nested calls join the outer one). Writers take turns, app-wide, as with SQLite's write lock:
 * a stock check, issue or delivery reads the balance and writes it in one go, and nobody can slip in between.
 */
export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  if (txConn.getStore()) return fn();
  await ready();
  const c = await pool().getConnection();
  const store: TxStore = { c, after: [] };
  let locked = false, committed = false;
  try {
    const [[got]] = (await c.query("SELECT GET_LOCK(?, 30) ok", [lockName()])) as any;
    if (Number(got?.ok) !== 1) throw new BusyError("The app is busy for a moment. Nothing was saved. Please try again.");
    locked = true;
    await c.beginTransaction();
    try {
      const r = await txConn.run(store, fn);
      await c.commit();
      committed = true;
      return r;
    } catch (e) {
      await c.rollback().catch(() => {});
      throw e;
    }
  } finally {
    if (locked) await c.query("SELECT RELEASE_LOCK(?)", [lockName()]).catch(() => {});
    c.release();
    if (committed) for (const f of store.after) detached(f);
  }
}
/** One lock per database, so two apps (or test runs) on the same server do not wait for each other. */
const lockName = () => `mr_tx:${process.env.DB_NAME || process.env.DATABASE_URL?.split("/").pop() || "mr"}`.slice(0, 64);

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const h = crypto.scryptSync(pw, salt, 64).toString("hex");
  return `scrypt$${salt}$${h}`;
}
export function checkPassword(pw: string, stored: string): boolean {
  const [, salt, h] = stored.split("$");
  if (!salt || !h) return false;
  const a = crypto.scryptSync(pw, salt, 64);
  const b = Buffer.from(h, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

type Q = Pick<mysql.Pool, "query">;
const first = async (p: Q, sql: string, args: Param[] = []) => ((await p.query(sql, args))[0] as Row[])[0];

/**
 * Once: the flow changed from "approve → stock check → purchase approval" to "stock check → one approval (only what must
 * be bought)". Records already on the way are moved onto the new flow so nothing gets stuck:
 * - lines waiting for the OLD first approval (not stock-checked yet) go to the stock check, with the asked quantity;
 * - POs waiting for purchase approval whose lines all came from approved requests are ready to email to the supplier
 *   (nobody is emailed by this move); POs with directly bought lines keep their one approval;
 * - Accounts people get the new Accounts page.
 */
/** Columns added after a table was first made (CREATE TABLE IF NOT EXISTS leaves an existing table as it is). */
async function addColumns(p: mysql.Pool) {
  const add: [string, string, string][] = [
    ["mr_pos", "cc_emails", "TEXT NULL"], ["co_suppliers", "bank_account", "TEXT NULL"],
    // Agents (lib/agents.ts): who did a step when it was not a person; the supplier's private upload link; the unpaid reminder.
    ["mr_history", "agent", "VARCHAR(60) NULL"], ["mr_pos", "supplier_token", "VARCHAR(64) NULL"], ["mr_pos", "unpaid_reminded_at", "TEXT NULL"],
    ["mr_po_docs", "doc_date", "TEXT NULL"], ["mr_po_docs", "uploaded_via", "VARCHAR(60) NULL"], ["mr_po_docs", "grn_id", "INT NULL"], // the delivery a tax invoice is for
    // A phone number on each user account, and whether that number is on WhatsApp.
    ["users", "phone", "VARCHAR(20) NULL"], ["users", "phone_whatsapp", "INT NOT NULL DEFAULT 0"],
    // Issue to Site: why a line in the store was not issued (it is kept in store and the request can close).
    ["mr_request_lines", "not_issued_reason", "TEXT NULL"], ["mr_request_lines", "not_issued_by", "INT NULL"], ["mr_request_lines", "not_issued_at", "TEXT NULL"],
    // Direct issue: a photo of the tool as it came back.
    ["mr_issue_returns", "photo", "TEXT NULL"],
    // Tools: how many of a request line are accounted for (back or lost), and how far the reminders of a direct issue went.
    ["mr_request_lines", "back_qty", "DOUBLE NOT NULL DEFAULT 0"], ["mr_issues", "overdue_stage", "INT NOT NULL DEFAULT 0"],
    // Given out as a material and made a tool after: moving the item back to Materials undoes it.
    ["mr_issue_lines", "made_tool", "INT NOT NULL DEFAULT 0"],
    // Emails that did not go out are tried again by the cron job; an LPO email that never got out is shown on its LPO.
    ["mr_mail_log", "tries", "INT NOT NULL DEFAULT 0"], ["mr_mail_log", "po_id", "INT NULL"],
    // When an email took the LPO to the supplier: stays known after the Outbox is cleared.
    ["mr_pos", "supplier_emailed_at", "TEXT NULL"],
    // Bought and kept in one unit, given out in another (1 m³ = 15 wheelbarrows); and the floor things went to.
    ["mr_items", "alt_unit", "VARCHAR(40) NULL"], ["mr_items", "alt_per", "DOUBLE NULL"], ["mr_issues", "floor_id", "INT NULL"], ["mr_gins", "floor_id", "INT NULL"],
    // The rule things went out with, kept when the item's rule is changed later.
    ["mr_issue_lines", "alt_unit", "VARCHAR(40) NULL"], ["mr_issue_lines", "alt_per", "DOUBLE NULL"], ["mr_gin_lines", "alt_unit", "VARCHAR(40) NULL"], ["mr_gin_lines", "alt_per", "DOUBLE NULL"],
  ];
  for (const [table, col, type] of add) {
    const has = await first(p, "SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name=?", [table, col]);
    // The cron job and the site can start together: the column the other one just added is fine.
    if (!has) await p.query(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`).catch((e) => { if (e?.code !== "ER_DUP_FIELDNAME") throw e; });
  }
}

async function migrateFlow(p: mysql.Pool) {
  if (await first(p, "SELECT 1 FROM mr_jobs WHERE name='migrate:flow-v2'")) return;
  const c = await p.getConnection();
  try {
    await c.beginTransaction();
    await c.query(`UPDATE mr_request_lines SET status='approved_stock_check', approved_qty=qty, approved_by=NULL, approved_at=NULL
      WHERE status='pending_approval' AND stock_checked_at IS NULL`);
    await c.query(`UPDATE mr_pos SET status='approved' WHERE status='pending_approval'
      AND NOT EXISTS (SELECT 1 FROM mr_po_lines pl WHERE pl.po_id=mr_pos.id AND pl.request_line_id IS NULL)`);
    await c.query("INSERT IGNORE INTO user_pages (user_id, page) SELECT DISTINCT user_id, 'accounts' FROM mr_roles WHERE role='accounts'");
    await c.query("INSERT INTO mr_jobs (name, ran_at) VALUES ('migrate:flow-v2', ?)", [now()]);
    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Once: every tool given out must come back. Items given out directly while they still counted as materials, and marked as
 * tools since, are tools out again; tools out without a return date get one, a week from now.
 */
async function migrateToolReturns(p: mysql.Pool) {
  if (await first(p, "SELECT 1 FROM mr_jobs WHERE name='migrate:tool-returns'")) return;
  const c = await p.getConnection();
  try {
    await c.beginTransaction();
    const [rows] = (await c.query(
      `SELECT l.id, l.issue_id, l.qty, i.company_id, i.number, i.closed_at, i.expected_return, it.name, it.unit FROM mr_issue_lines l JOIN mr_issues i ON i.id=l.issue_id JOIN mr_items it ON it.id=l.item_id
       WHERE l.is_tool=0 AND it.is_tool=1 AND l.qty - l.returned_qty - l.lost_qty > 1e-9`,
    )) as any;
    for (const r of rows as Row[]) {
      await c.query("UPDATE mr_issue_lines SET is_tool=1, made_tool=1 WHERE id=?", [r.id]);
      // An issue still open has another tool out: its own date and reminders stay.
      if (r.closed_at) await c.query("UPDATE mr_issues SET closed_at=NULL, overdue_stage=0, expected_return=? WHERE id=?",
        [String(r.expected_return || "") >= daysFromToday(0) ? r.expected_return : daysFromToday(7), r.issue_id]);
      await c.query("INSERT INTO mr_history (company_id, entity, entity_id, ref, action, note, created_at) VALUES (?,'issue',?,?,'Opened again: the tool must come back',?,?)",
        [r.company_id, r.issue_id, r.number, `${r.name} ${r.qty} ${r.unit}: it counted as a material when it was given out`, now()]);
    }
    // Request lines still on their way follow their stock item (what already went out as a material stays used up).
    await c.query(`UPDATE mr_request_lines l JOIN mr_items it ON it.id=l.item_id JOIN mr_requests r ON r.id=l.request_id SET l.is_tool=1, l.back_qty=COALESCE(l.issued_qty,0)
      WHERE l.is_tool=0 AND it.is_tool=1 AND r.closed_at IS NULL AND r.cancelled_at IS NULL AND l.status NOT IN ('issued','returned','tools_out','kept_in_store','rejected','cancelled')`);
    // The request's type follows its lines, or a costly tool would skip the approval limit for tools.
    await c.query(`UPDATE mr_requests r JOIN (SELECT request_id, MIN(is_tool) lo, MAX(is_tool) hi FROM mr_request_lines GROUP BY request_id) x ON x.request_id=r.id
      SET r.type=IF(x.lo=1,'tool','mixed') WHERE x.hi=1 AND r.type='material' AND r.closed_at IS NULL AND r.cancelled_at IS NULL`);
    await c.query("UPDATE mr_issues SET expected_return=? WHERE closed_at IS NULL AND (expected_return IS NULL OR expected_return='')", [daysFromToday(7)]);
    await c.query("INSERT INTO mr_jobs (name, ran_at) VALUES ('migrate:tool-returns', ?)", [now()]);
    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}

/** Empties the Outbox: every email but those still on their way, and those of an LPO whose newest email did not get out (it must still be sent again) or that has one on its way (the newer ones stop it from going twice). */
export const CLEAR_OUTBOX = `DELETE m FROM mr_mail_log m LEFT JOIN
  (SELECT x.po_id FROM mr_mail_log x JOIN (SELECT MAX(id) id FROM mr_mail_log WHERE po_id IS NOT NULL GROUP BY po_id) n ON n.id=x.id WHERE x.status='failed'
   UNION SELECT po_id FROM mr_mail_log WHERE status='queued' AND po_id IS NOT NULL) f ON f.po_id=m.po_id
  WHERE m.status<>'queued' AND f.po_id IS NULL`;

/** Once, asked for at go-live (29 Dec 2026): the emails of the test weeks go. After that the button on the Outbox page does it. */
export async function clearOutboxOnce(p: mysql.Pool) {
  if (await first(p, "SELECT 1 FROM mr_jobs WHERE name='clear:outbox-2026-12-29'")) return;
  // Emails from before the LPO was noted on them: find it by the subject, then write on each LPO that the supplier got it.
  await p.query(`UPDATE mr_mail_log m JOIN mr_pos p ON p.company_id=m.company_id
    AND (m.subject LIKE CONCAT('%Local Purchase Order ', p.number) OR m.subject LIKE CONCAT('%Local Purchase Order ', p.number, ' (deliver by %')) SET m.po_id=p.id WHERE m.po_id IS NULL`);
  await p.query(`UPDATE mr_pos p JOIN (SELECT po_id, MAX(created_at) at FROM mr_mail_log WHERE status='sent' AND po_id IS NOT NULL GROUP BY po_id) m ON m.po_id=p.id
    SET p.supplier_emailed_at=m.at WHERE p.supplier_emailed_at IS NULL`);
  await p.query(CLEAR_OUTBOX);
  await p.query("INSERT IGNORE INTO mr_jobs (name, ran_at) VALUES ('clear:outbox-2026-12-29', ?)", [now()]);
}

/** Once: the JVC school gets its floors, and what already went out is put on the floor its place names. */
export async function seedFloorsOnce(p: mysql.Pool) {
  if (await first(p, "SELECT 1 FROM mr_jobs WHERE name='seed:floors'")) return;
  const c = await p.getConnection();
  try {
    await c.beginTransaction();
    // Two starting at once: the second waits here, then finds it done. All of it is saved, or nothing.
    const [job] = (await c.query("INSERT IGNORE INTO mr_jobs (name, ran_at) VALUES ('seed:floors', ?)", [now()])) as any;
    if (job.affectedRows) await seedFloors(c);
    await c.commit();
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}
async function seedFloors(p: mysql.PoolConnection) {
  const [sites] = (await p.query("SELECT id FROM mr_sites s WHERE (UPPER(code) LIKE 'JVC%' OR UPPER(name) LIKE '%JVC%' OR UPPER(store_name) LIKE '%JVC%') AND NOT EXISTS (SELECT 1 FROM mr_floors f WHERE f.site_id=s.id)")) as any;
  for (const s of sites as Row[]) for (const [i, name] of USUAL_FLOORS.entries()) await p.query("INSERT INTO mr_floors (site_id, name, pos) VALUES (?,?,?)", [s.id, name, i]);
  const [floors] = (await p.query("SELECT id, site_id, name FROM mr_floors")) as any;
  for (const table of ["mr_issues", "mr_gins"]) {
    const [rows] = (await p.query(`SELECT id, site_id, location FROM ${table} WHERE floor_id IS NULL AND location IS NOT NULL`)) as any;
    for (const r of rows as Row[]) {
      const f = floorIn(r.location, (floors as any[]).filter((x) => x.site_id === r.site_id));
      if (f) await p.query(`UPDATE ${table} SET floor_id=? WHERE id=?`, [f.id, r.id]);
    }
  }
}

/** Issue to Site became its own page: whoever could open Receiving gets it once (Owner/Admin can untick it after). */
async function migrateIssuePage(p: mysql.Pool) {
  if (await first(p, "SELECT 1 FROM mr_jobs WHERE name='migrate:issue-page'")) return;
  // MySQL cannot read and write user_pages in one statement: read first.
  const [rows] = (await p.query("SELECT DISTINCT user_id FROM user_pages WHERE page='receiving'")) as any;
  for (const r of rows as Row[]) await p.query("INSERT IGNORE INTO user_pages (user_id, page) VALUES (?, 'issue')", [r.user_id]);
  await p.query("INSERT INTO mr_jobs (name, ran_at) VALUES ('migrate:issue-page', ?)", [now()]);
}

/**
 * Strict pages (once): store keepers and Accounts lose the Purchase Orders page their roles no longer give,
 * unless another role of theirs needs it. Owner/Admin is not touched (they open every page anyway).
 */
async function migrateStrictPages(p: mysql.Pool) {
  if (await first(p, "SELECT 1 FROM mr_jobs WHERE name='migrate:strict-pages'")) return;
  const [rows] = (await p.query(
    "SELECT u.id, GROUP_CONCAT(DISTINCT r.role) roles FROM users u JOIN mr_roles r ON r.user_id=u.id WHERE u.is_admin=0 GROUP BY u.id",
  )) as any;
  for (const r of rows as Row[]) {
    const roles = String(r.roles).split(",");
    if (!roles.some((x) => x === "store_keeper" || x === "accounts")) continue;
    if (!roles.some((x) => (ROLE_PAGES[x] ?? []).includes("pos"))) await p.query("DELETE FROM user_pages WHERE user_id=? AND page='pos'", [r.id]);
  }
  await p.query("INSERT INTO mr_jobs (name, ran_at) VALUES ('migrate:strict-pages', ?)", [now()]);
}

/**
 * "Raise requests" tick box (once): everyone who could raise requests before keeps it, so nobody is cut off
 * on the day it arrives. From then on only the people ticked on the Users page (and Owner/Admin) raise requests.
 * Accounts-only people never could, so they are not ticked.
 */
async function migrateRaisePage(p: mysql.Pool) {
  if (await first(p, "SELECT 1 FROM mr_jobs WHERE name='migrate:raise-page'")) return;
  const [users] = (await p.query("SELECT id FROM users WHERE is_admin=0")) as any;
  for (const u of users as Row[]) {
    const [roles] = (await p.query("SELECT role FROM mr_roles WHERE user_id=?", [u.id])) as any;
    const [pages] = (await p.query("SELECT page FROM user_pages WHERE user_id=?", [u.id])) as any;
    const r = (roles as Row[]).map((x) => String(x.role)), pg = (pages as Row[]).map((x) => String(x.page));
    const accountsOnly = (r.includes("accounts") || pg.includes("accounts")) && r.every((x) => x === "accounts") && pg.every((x) => x === "accounts");
    if (!accountsOnly) await p.query("INSERT IGNORE INTO user_pages (user_id, page) VALUES (?, 'new_request')", [u.id]);
  }
  await p.query("INSERT INTO mr_jobs (name, ran_at) VALUES ('migrate:raise-page', ?)", [now()]);
}

export const DEFAULT_SITES = [
  { code: "JVC", name: "JVC School Project", kind: "project", store: "JVC Store" },
  { code: "AYL", name: "Ayla Residence", kind: "building", store: "Ayla Store" },
  { code: "PPL", name: "Park Place", kind: "building", store: "Park Place Store" },
  { code: "AWS", name: "Al Warsan Yard", kind: "yard", store: "Al Warsan Yard" },
];

/** Give a company its four starting stores and default settings, if it has none yet. */
export async function setupCompany(cid: number, given?: Q) {
  if (!given) await ready();
  const p: Q = given ?? ({ query: (sql: string, a?: any) => (txConn.getStore()?.c ?? pool()).query(sql, a) } as Q);
  const has = await first(p, "SELECT COUNT(*) c FROM mr_sites WHERE company_id=?", [cid]);
  if (Number(has?.c) === 0) {
    for (const s of DEFAULT_SITES) await p.query("INSERT INTO mr_sites (company_id, code, name, kind, store_name) VALUES (?,?,?,?,?)", [cid, s.code, s.name, s.kind, s.store]);
  }
  const defaults: [string, string][] = [
    ["stale_days", "7"], ["vat_rate", "5"], ["allow_self_approve", "0"], ["report_to", ""], ["new_request_cc", ""],
    ["signer_title", "Purchase Officer"], ["default_contact", ""],
    ["tool_approval_threshold", "0"], // AED; tool/equipment at or above it needs the purchase approver. 0 = off
  ];
  for (const [k, v] of defaults) await p.query("INSERT IGNORE INTO mr_settings (company_id, name, value) VALUES (?,?,?)", [cid, k, v]);
}

/** First run of page access: tick the pages each user's roles already let them open, so nothing is lost. */
async function backfillPages(p: mysql.Pool) {
  const [rows] = (await p.query("SELECT DISTINCT user_id, role FROM mr_roles")) as any;
  for (const r of rows as Row[]) {
    for (const pg of ROLE_PAGES[String(r.role)] ?? []) await p.query("INSERT IGNORE INTO user_pages (user_id, page) VALUES (?, ?)", [r.user_id, pg]);
  }
}

/** Demo data on an empty database (no users yet). Returns true when it seeded. */
async function seed(p: mysql.Pool): Promise<boolean> {
  const n = await first(p, "SELECT COUNT(*) c FROM users");
  if (Number(n?.c) > 0) return false;
  const t = now();
  const pw = hashPassword(process.env.MR_SEED_PASSWORD || "test@1234");
  const c = await p.getConnection();
  const ins = async (sql: string, a: Param[]) => Number(((await c.query(sql, a))[0] as mysql.ResultSetHeader).insertId);
  try {
    await c.beginTransaction();
    const addUser = (name: string, email: string, admin: number) =>
      ins("INSERT INTO users (name, email, password_hash, is_admin, created_at) VALUES (?,?,?,?,?)", [name, email, pw, admin, t]);
    const test = await addUser("Test", "shahariyaschatheri10@gmail.com", 1);
    await addUser("Site Engineer (demo)", "engineer@demo.local", 0);
    const store = await addUser("Store Keeper (demo)", "store@demo.local", 0);
    const coord = await addUser("Coordinator (demo)", "coordinator@demo.local", 0);
    const buyer = await addUser("Purchase Approver (demo)", "purchase@demo.local", 0);
    const acc = await addUser("Accounts (demo)", "accounts@demo.local", 0);

    const cos: number[] = [];
    for (const nm of ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"]) cos.push(await ins("INSERT INTO companies (name) VALUES (?)", [nm]));
    const addRole = (cid: number, uid: number, role: string) =>
      ins("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", [cid, uid, role, null, t]);
    for (const cid of cos) {
      await setupCompany(cid, c);
      await addRole(cid, test, "request_approver");
      await addRole(cid, test, "settings");
      await addRole(cid, store, "store_keeper");
      await addRole(cid, coord, "coordinator");
      await addRole(cid, buyer, "purchase_approver");
      await addRole(cid, acc, "accounts");
    }
    const [madar, mankhool] = cos;
    const addSup = (cid: number, ...v: string[]) =>
      ins("INSERT INTO co_suppliers (company_id, name, phone, email, address, contact_person, created_at) VALUES (?,?,?,?,?,?,?)", [cid, ...v, t]);
    await addSup(madar, "Al Noor Building Materials LLC", "+971 4 555 0101", "sales@alnoor.example", "Al Quoz Industrial 3, Dubai", "Rashid");
    await addSup(madar, "Gulf Steel Trading", "+971 4 555 0202", "orders@gulfsteel.example", "Jebel Ali, Dubai", "Anil");
    await addSup(mankhool, "Emirates Tools & Hardware", "+971 6 555 0303", "info@eth.example", "Industrial Area 12, Sharjah", "Fatima");
    await addSup(mankhool, "Al Noor Building Materials LLC", "+971 4 555 0101", "sales@alnoor.example", "Al Quoz Industrial 3, Dubai", "Rashid");

    const jvc = Number((await first(c, "SELECT id FROM mr_sites WHERE company_id=? AND code='JVC'", [madar]))!.id);
    const items: [string, string, string, number, number][] = [
      ["Cement OPC 50kg", "bag", "Cement", 20, 120],
      ["Steel rebar 12mm", "ton", "Steel", 2, 5],
      ["Plywood 18mm", "sheet", "Timber", 10, 0],
      ["Concrete vibrator", "pcs", "Tools", 0, 2],
    ];
    for (const [name, unit, cat, reorder, qty] of items) {
      const iid = await ins("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,?,?,?,?,?,?)", [madar, name, unit, cat, reorder, t, cat === "Tools" ? 1 : 0]);
      if (qty > 0) await ins("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, user_id, created_at) VALUES (?,?,?,?,?,?,?,?)", [madar, iid, jvc, "opening", qty, "Opening stock (seed)", test, t]);
    }
    await c.commit();
    return true;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}
