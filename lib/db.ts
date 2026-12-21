import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { now } from "./time";
import { ROLE_PAGES } from "./shared";

export const DATA_DIR = process.env.MR_DATA_DIR || path.join(process.cwd(), "data");
export const UPLOAD_DIR = path.join(DATA_DIR, "uploads");

type Row = Record<string, any>;

const g = globalThis as unknown as { __mrdb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!g.__mrdb) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const file = process.env.MR_DB_FILE || path.join(DATA_DIR, "mr.db");
    const d = new DatabaseSync(file);
    d.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    const newPages = migrate(d);
    seed(d);
    if (newPages) backfillPages(d);
    g.__mrdb = d;
  }
  return g.__mrdb;
}

/** Close and forget the connection (tests use this to switch files). */
export function resetDb() {
  g.__mrdb?.close();
  g.__mrdb = undefined;
}

// node:sqlite rows have a null prototype; copy them into plain objects so React can pass them to client components.
export function all<T = Row>(sql: string, ...p: SQLInputValue[]): T[] {
  return db().prepare(sql).all(...p).map((r) => ({ ...r })) as T[];
}
export function one<T = Row>(sql: string, ...p: SQLInputValue[]): T | undefined {
  const r = db().prepare(sql).get(...p);
  return r ? ({ ...r } as T) : undefined;
}
export function run(sql: string, ...p: SQLInputValue[]) {
  const r = db().prepare(sql).run(...p);
  return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
}
export function val<T = any>(sql: string, ...p: SQLInputValue[]): T | undefined {
  const r = db().prepare(sql).get(...p) as Row | undefined;
  return r ? (Object.values(r)[0] as T) : undefined;
}

let txDepth = 0;
/** Run fn in a transaction (nested calls join the outer one). */
export function tx<T>(fn: () => T): T {
  const d = db();
  if (txDepth > 0) return fn();
  d.exec("BEGIN IMMEDIATE");
  txDepth++;
  try {
    const r = fn();
    txDepth--;
    d.exec("COMMIT");
    return r;
  } catch (e) {
    txDepth--;
    d.exec("ROLLBACK");
    throw e;
  }
}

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

// Safe to run again: every statement is IF NOT EXISTS.
const PO_LINES_SQL = `CREATE TABLE IF NOT EXISTS mr_po_lines (
  id INTEGER PRIMARY KEY, po_id INTEGER NOT NULL REFERENCES mr_pos(id) ON DELETE CASCADE,
  request_line_id INTEGER REFERENCES mr_request_lines(id), item_id INTEGER REFERENCES mr_items(id), has_expiry INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL, unit TEXT NOT NULL,
  qty REAL NOT NULL, unit_price REAL NOT NULL, received_qty REAL NOT NULL DEFAULT 0
);`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, has_construction INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, is_construction INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS co_suppliers (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), name TEXT NOT NULL,
  phone TEXT, email TEXT, address TEXT, trn TEXT, contact_person TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mr_sites (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), code TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'project', store_name TEXT NOT NULL, project_ref TEXT, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS mr_zones (
  id INTEGER PRIMARY KEY, site_id INTEGER NOT NULL REFERENCES mr_sites(id) ON DELETE CASCADE, name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mr_roles (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL, site_id INTEGER REFERENCES mr_sites(id), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mr_settings (
  company_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT, PRIMARY KEY (company_id, key)
);
CREATE TABLE IF NOT EXISTS mr_sequences (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mr_items (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), name TEXT NOT NULL, unit TEXT NOT NULL,
  category TEXT, reorder_level REAL NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mr_requests (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), number TEXT UNIQUE,
  site_id INTEGER NOT NULL REFERENCES mr_sites(id), type TEXT NOT NULL DEFAULT 'material',
  required_by TEXT NOT NULL, delivery_location TEXT, notes TEXT, requester_role TEXT,
  vehicle_type TEXT, offloading_method TEXT, offloading_crew TEXT, access_checked TEXT, storage_location TEXT,
  is_draft INTEGER NOT NULL DEFAULT 1, requested_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, submitted_at TEXT, cancelled_at TEXT, cancel_reason TEXT,
  closed_at TEXT, closed_by INTEGER
);
CREATE TABLE IF NOT EXISTS mr_request_lines (
  id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL REFERENCES mr_requests(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL, description TEXT NOT NULL, unit TEXT NOT NULL, qty REAL NOT NULL, est_price REAL NOT NULL,
  location_of_use TEXT, purpose TEXT, has_expiry INTEGER NOT NULL DEFAULT 0, shelf_life TEXT, storage_condition TEXT, expiry_risk TEXT,
  item_id INTEGER REFERENCES mr_items(id), status TEXT NOT NULL DEFAULT 'draft',
  approved_qty REAL, approved_by INTEGER, approved_at TEXT, reject_reason TEXT,
  stock_qty REAL, stock_checked_by INTEGER, stock_checked_at TEXT, parent_line_id INTEGER,
  received_qty REAL NOT NULL DEFAULT 0, issued_qty REAL, issue_location TEXT, issued_at TEXT, issued_by INTEGER,
  expected_return TEXT, returned_at TEXT, return_condition TEXT, return_late INTEGER, overdue_alert_sent TEXT
);
CREATE TABLE IF NOT EXISTS mr_pos (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id), number TEXT NOT NULL UNIQUE,
  site_id INTEGER NOT NULL REFERENCES mr_sites(id), supplier_id INTEGER NOT NULL REFERENCES co_suppliers(id),
  status TEXT NOT NULL, payment_terms TEXT, delivery_date TEXT, contact_person TEXT, quotation_ref TEXT, quotation_date TEXT,
  notes TEXT, vat_rate REAL NOT NULL DEFAULT 5, created_by INTEGER NOT NULL, created_at TEXT NOT NULL,
  decided_by INTEGER, decided_at TEXT, reject_reason TEXT, sent_at TEXT, confirmed_at TEXT, closed_at TEXT, cancelled_at TEXT,
  payment_ref TEXT, paid_at TEXT, paid_by INTEGER
);
${PO_LINES_SQL}
CREATE TABLE IF NOT EXISTS mr_grns (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, number TEXT NOT NULL UNIQUE, po_id INTEGER NOT NULL REFERENCES mr_pos(id),
  site_id INTEGER NOT NULL, location TEXT NOT NULL, dn_ref TEXT, photo TEXT, received_by INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mr_grn_lines (
  id INTEGER PRIMARY KEY, grn_id INTEGER NOT NULL REFERENCES mr_grns(id) ON DELETE CASCADE,
  po_line_id INTEGER NOT NULL REFERENCES mr_po_lines(id), qty_received REAL NOT NULL, qty_rejected REAL NOT NULL DEFAULT 0,
  reject_reason TEXT, batch_date TEXT, expiry_date TEXT
);
CREATE TABLE IF NOT EXISTS mr_stock_ledger (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, item_id INTEGER NOT NULL REFERENCES mr_items(id),
  site_id INTEGER NOT NULL REFERENCES mr_sites(id), movement TEXT NOT NULL, qty REAL NOT NULL, reason TEXT,
  ref_type TEXT, ref_id INTEGER, request_line_id INTEGER, user_id INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mr_history (
  id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, entity TEXT NOT NULL, entity_id INTEGER, ref TEXT,
  action TEXT NOT NULL, field TEXT, old_value TEXT, new_value TEXT, note TEXT, user_id INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mr_email_actions (
  id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, entity_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT, used_action TEXT, replaced_at TEXT
);
CREATE TABLE IF NOT EXISTS mr_mail_log (
  id INTEGER PRIMARY KEY, company_id INTEGER, to_addr TEXT NOT NULL, intended_to TEXT, subject TEXT NOT NULL, html TEXT NOT NULL,
  status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_lines_req ON mr_request_lines(request_id);
CREATE INDEX IF NOT EXISTS ix_ledger_item ON mr_stock_ledger(item_id, site_id);
CREATE INDEX IF NOT EXISTS ix_hist ON mr_history(entity, entity_id);
CREATE INDEX IF NOT EXISTS ix_roles ON mr_roles(company_id, user_id);
`;

/** Returns true when the page-access table was just made, so existing users get the pages they could open before. */
function migrate(d: DatabaseSync): boolean {
  const hadPages = !!d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_pages'").get();
  d.exec(SCHEMA);
  // Page access: which menu pages a (non-admin) user may open. Owner/Admin sees everything.
  d.exec("CREATE TABLE IF NOT EXISTS user_pages (user_id INTEGER NOT NULL REFERENCES users(id), page TEXT NOT NULL, PRIMARY KEY (user_id, page))");
  // System email settings (one row): the master switch and the sender name shown as "<person> via <sender name>".
  d.exec(`CREATE TABLE IF NOT EXISTS app_email_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL DEFAULT 1, from_name TEXT NOT NULL DEFAULT 'Material Requests',
    updated_by INTEGER, updated_at TEXT
  ); INSERT OR IGNORE INTO app_email_settings (id) VALUES (1);`);
  const cols = (d.prepare("PRAGMA table_info(mr_mail_log)").all() as Row[]).map((c) => c.name);
  if (!cols.includes("from_name")) d.exec("ALTER TABLE mr_mail_log ADD COLUMN from_name TEXT");
  if (!cols.includes("reply_to")) d.exec("ALTER TABLE mr_mail_log ADD COLUMN reply_to TEXT");
  if (!cols.includes("attachments")) d.exec("ALTER TABLE mr_mail_log ADD COLUMN attachments TEXT"); // JSON [{filename, html}]
  // Supplier master record: trade licence and the items/categories they supply.
  const supCols = (d.prepare("PRAGMA table_info(co_suppliers)").all() as Row[]).map((c) => c.name);
  if (!supCols.includes("trade_licence")) d.exec("ALTER TABLE co_suppliers ADD COLUMN trade_licence TEXT");
  if (!supCols.includes("categories")) d.exec("ALTER TABLE co_suppliers ADD COLUMN categories TEXT");
  // Tools & equipment are kept apart from materials on the Stock page. Existing items: the "Tools" category or used on a tool request.
  const itemCols = (d.prepare("PRAGMA table_info(mr_items)").all() as Row[]).map((c) => c.name);
  if (!itemCols.includes("is_tool")) {
    d.exec(`ALTER TABLE mr_items ADD COLUMN is_tool INTEGER NOT NULL DEFAULT 0;
      UPDATE mr_items SET is_tool=1 WHERE lower(coalesce(category,'')) LIKE '%tool%' OR lower(coalesce(category,'')) LIKE '%equipment%'
        OR id IN (SELECT l.item_id FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE r.type='tool' AND l.item_id IS NOT NULL);`);
  }
  // Low-stock alert: when the request approvers were last told this item ran low (cleared once it is back above the level).
  if (!(d.prepare("PRAGMA table_info(mr_items)").all() as Row[]).some((c) => c.name === "low_alert_at")) d.exec("ALTER TABLE mr_items ADD COLUMN low_alert_at TEXT");
  // Direct purchases: a PO line need not come from a request. Older databases had request_line_id NOT NULL, so rebuild the table once.
  // (New table first, then drop and rename, so mr_grn_lines keeps pointing at "mr_po_lines".)
  const poCols = d.prepare("PRAGMA table_info(mr_po_lines)").all() as Row[];
  if (!poCols.some((c) => c.name === "item_id")) {
    d.exec(`PRAGMA foreign_keys=OFF; BEGIN;
      ${PO_LINES_SQL.replace("mr_po_lines (", "mr_po_lines_new (")}
      INSERT INTO mr_po_lines_new (id, po_id, request_line_id, description, unit, qty, unit_price, received_qty)
        SELECT id, po_id, request_line_id, description, unit, qty, unit_price, received_qty FROM mr_po_lines;
      DROP TABLE mr_po_lines;
      ALTER TABLE mr_po_lines_new RENAME TO mr_po_lines;
      COMMIT; PRAGMA foreign_keys=ON;`);
  }
  // Automatic reminders (lib/automation.ts): when each step started and which reminders went out.
  const addCols = (table: string, cols: Record<string, string>) => {
    const have = (d.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((c) => c.name);
    for (const [c, def] of Object.entries(cols)) if (!have.includes(c)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${def}`);
  };
  addCols("mr_requests", { approval_sent_at: "TEXT", approval_reminded_at: "TEXT", approval_escalated_at: "TEXT", ready_since: "TEXT", ready_reminded_at: "TEXT" });
  const hadStage = (d.prepare("PRAGMA table_info(mr_request_lines)").all() as Row[]).some((c) => c.name === "overdue_stage");
  addCols("mr_request_lines", { to_buy_at: "TEXT", to_buy_reminded_at: "TEXT", overdue_stage: "INTEGER NOT NULL DEFAULT 0" });
  // Tools already alerted under the old one-off alert went to coordinators and approvers: that is stage 2.
  if (!hadStage) d.exec("UPDATE mr_request_lines SET overdue_stage=2 WHERE overdue_alert_sent IS NOT NULL");
  // Material or tool is decided per line, so one request can hold both. Older lines take the type of their request.
  const hadLineTool = (d.prepare("PRAGMA table_info(mr_request_lines)").all() as Row[]).some((c) => c.name === "is_tool");
  addCols("mr_request_lines", { is_tool: "INTEGER NOT NULL DEFAULT 0" });
  if (!hadLineTool) d.exec("UPDATE mr_request_lines SET is_tool=1 WHERE request_id IN (SELECT id FROM mr_requests WHERE type='tool')");
  // A deleted user with work in their name stays as a name only (lib/mr.ts deleteUser).
  addCols("users", { deleted_at: "TEXT", job_title: "TEXT" }); // job_title: the position shown on requests
  addCols("mr_grn_lines", { expiry_alert_sent: "TEXT" });
  d.exec("CREATE TABLE IF NOT EXISTS mr_jobs (key TEXT PRIMARY KEY, ran_at TEXT NOT NULL)");
  // GPS: each site's map location, and where the phone was when goods were received.
  addCols("mr_sites", { lat: "REAL", lng: "REAL", radius_m: "INTEGER NOT NULL DEFAULT 300" });
  addCols("mr_grns", { gps_lat: "REAL", gps_lng: "REAL", gps_accuracy: "REAL", gps_at: "TEXT", gps_distance_m: "REAL", gps_check: "TEXT", gps_reason: "TEXT" });
  // Goods Issue Note: one per issue, for one request.
  d.exec(`CREATE TABLE IF NOT EXISTS mr_gins (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, number TEXT NOT NULL UNIQUE, request_id INTEGER NOT NULL REFERENCES mr_requests(id),
    site_id INTEGER NOT NULL, source_site_id INTEGER, transfer_note TEXT, location TEXT NOT NULL, cost_code TEXT, department TEXT,
    issue_status TEXT NOT NULL, received_by_name TEXT, signature TEXT, notes TEXT,
    issued_by INTEGER NOT NULL, created_at TEXT NOT NULL,
    verified_by INTEGER, verified_at TEXT, authorised_by INTEGER, authorised_at TEXT,
    gps_lat REAL, gps_lng REAL, gps_accuracy REAL, gps_at TEXT, gps_distance_m REAL, gps_check TEXT, gps_reason TEXT
  );
  CREATE TABLE IF NOT EXISTS mr_gin_lines (
    id INTEGER PRIMARY KEY, gin_id INTEGER NOT NULL REFERENCES mr_gins(id) ON DELETE CASCADE, request_line_id INTEGER NOT NULL REFERENCES mr_request_lines(id),
    item_id INTEGER, description TEXT NOT NULL, spec TEXT, unit TEXT NOT NULL, qty_requested REAL NOT NULL, qty_issued REAL NOT NULL, balance REAL NOT NULL DEFAULT 0,
    expected_return TEXT, remarks TEXT
  );`);
  // Proforma invoices the supplier sends against an LPO (uploaded on the PO, emailed to Accounts). kind leaves room for other papers.
  d.exec(`CREATE TABLE IF NOT EXISTS mr_po_docs (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, po_id INTEGER NOT NULL REFERENCES mr_pos(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'proforma', file TEXT NOT NULL, original_name TEXT, doc_ref TEXT, amount REAL, notes TEXT,
    uploaded_by INTEGER, uploaded_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ix_po_docs ON mr_po_docs(po_id);`);
  addCols("mr_pos", { proforma_at: "TEXT" });
  // Live updates read the newest history / ledger id per company on every open page: keep that a quick index lookup.
  d.exec(`CREATE INDEX IF NOT EXISTS ix_hist_co ON mr_history(company_id, id);
    CREATE INDEX IF NOT EXISTS ix_ledger_co ON mr_stock_ledger(company_id, id);`);
  migrateFlow(d);
  return !hadPages;
}

/**
 * Once: the flow changed from "approve → stock check → purchase approval" to "stock check → one approval (only what must
 * be bought)". Records already on the way are moved onto the new flow so nothing gets stuck:
 * - lines waiting for the OLD first approval (not stock-checked yet) go to the stock check, with the asked quantity;
 * - POs waiting for purchase approval whose lines all came from approved requests are ready to email to the supplier
 *   (nobody is emailed by this move); POs with directly bought lines keep their one approval;
 * - Accounts people get the new Accounts page.
 */
function migrateFlow(d: DatabaseSync) {
  if (d.prepare("SELECT 1 FROM mr_jobs WHERE key='migrate:flow-v2'").get()) return;
  d.exec(`BEGIN;
    UPDATE mr_request_lines SET status='approved_stock_check', approved_qty=qty, approved_by=NULL, approved_at=NULL
      WHERE status='pending_approval' AND stock_checked_at IS NULL;
    UPDATE mr_pos SET status='approved' WHERE status='pending_approval'
      AND NOT EXISTS (SELECT 1 FROM mr_po_lines pl WHERE pl.po_id=mr_pos.id AND pl.request_line_id IS NULL);
    INSERT OR IGNORE INTO user_pages (user_id, page) SELECT DISTINCT user_id, 'accounts' FROM mr_roles WHERE role='accounts';
    INSERT INTO mr_jobs (key, ran_at) VALUES ('migrate:flow-v2', datetime('now'));
    COMMIT;`);
}

export const DEFAULT_SITES = [
  { code: "JVC", name: "JVC School Project", kind: "project", store: "JVC Store" },
  { code: "AYL", name: "Ayla Residence", kind: "building", store: "Ayla Store" },
  { code: "PPL", name: "Park Place", kind: "building", store: "Park Place Store" },
  { code: "AWS", name: "Al Warsan Yard", kind: "yard", store: "Al Warsan Yard" },
];

/** Give a company its four starting stores and default settings, if it has none yet. */
export function setupCompany(d: DatabaseSync, cid: number) {
  const has = d.prepare("SELECT COUNT(*) c FROM mr_sites WHERE company_id=?").get(cid) as Row;
  if (Number(has.c) === 0) {
    const ins = d.prepare("INSERT INTO mr_sites (company_id, code, name, kind, store_name) VALUES (?,?,?,?,?)");
    for (const s of DEFAULT_SITES) ins.run(cid, s.code, s.name, s.kind, s.store);
  }
  const set = d.prepare("INSERT OR IGNORE INTO mr_settings (company_id, key, value) VALUES (?,?,?)");
  set.run(cid, "stale_days", "7");
  set.run(cid, "vat_rate", "5");
  set.run(cid, "allow_self_approve", "0");
  set.run(cid, "report_to", "");
  set.run(cid, "new_request_cc", "");
  set.run(cid, "signer_title", "Purchase Officer");
  set.run(cid, "default_contact", "");
  set.run(cid, "tool_approval_threshold", "0"); // AED; tool/equipment at or above it needs the purchase approver. 0 = off
}

/** First run of page access: tick the pages each user's roles already let them open, so nothing is lost. */
function backfillPages(d: DatabaseSync) {
  const add = d.prepare("INSERT OR IGNORE INTO user_pages (user_id, page) VALUES (?, ?)");
  for (const r of d.prepare("SELECT DISTINCT user_id, role FROM mr_roles").all() as Row[]) {
    for (const p of ROLE_PAGES[String(r.role)] ?? []) add.run(r.user_id as number, p);
  }
}

function seed(d: DatabaseSync) {
  const n = d.prepare("SELECT COUNT(*) c FROM users").get() as Row;
  if (Number(n.c) > 0) return;
  const t = now();
  const pw = hashPassword(process.env.MR_SEED_PASSWORD || "test@1234");
  d.exec("BEGIN");
  try {
    const addUser = d.prepare("INSERT INTO users (name, email, password_hash, is_admin, created_at) VALUES (?,?,?,?,?)");
    const test = Number(addUser.run("Test", "shahariyaschatheri10@gmail.com", pw, 1, t).lastInsertRowid);
    const eng = Number(addUser.run("Site Engineer (demo)", "engineer@demo.local", pw, 0, t).lastInsertRowid);
    const store = Number(addUser.run("Store Keeper (demo)", "store@demo.local", pw, 0, t).lastInsertRowid);
    const coord = Number(addUser.run("Coordinator (demo)", "coordinator@demo.local", pw, 0, t).lastInsertRowid);
    const buyer = Number(addUser.run("Purchase Approver (demo)", "purchase@demo.local", pw, 0, t).lastInsertRowid);
    const acc = Number(addUser.run("Accounts (demo)", "accounts@demo.local", pw, 0, t).lastInsertRowid);

    const addCo = d.prepare("INSERT INTO companies (name) VALUES (?)");
    const cos = ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"].map((nm) => Number(addCo.run(nm).lastInsertRowid));
    const addRole = d.prepare("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)");
    const addSup = d.prepare("INSERT INTO co_suppliers (company_id, name, phone, email, address, contact_person, created_at) VALUES (?,?,?,?,?,?,?)");
    const addItem = d.prepare("INSERT INTO mr_items (company_id, name, unit, category, reorder_level, created_at, is_tool) VALUES (?,?,?,?,?,?,?)");
    const addLedger = d.prepare("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, user_id, created_at) VALUES (?,?,?,?,?,?,?,?)");

    for (const cid of cos) {
      setupCompany(d, cid);
      addRole.run(cid, test, "request_approver", null, t);
      addRole.run(cid, test, "settings", null, t);
      addRole.run(cid, store, "store_keeper", null, t);
      addRole.run(cid, coord, "coordinator", null, t);
      addRole.run(cid, buyer, "purchase_approver", null, t);
      addRole.run(cid, acc, "accounts", null, t);
    }
    void eng;
    const [madar, mankhool] = cos;
    addSup.run(madar, "Al Noor Building Materials LLC", "+971 4 555 0101", "sales@alnoor.example", "Al Quoz Industrial 3, Dubai", "Rashid", t);
    addSup.run(madar, "Gulf Steel Trading", "+971 4 555 0202", "orders@gulfsteel.example", "Jebel Ali, Dubai", "Anil", t);
    addSup.run(mankhool, "Emirates Tools & Hardware", "+971 6 555 0303", "info@eth.example", "Industrial Area 12, Sharjah", "Fatima", t);
    addSup.run(mankhool, "Al Noor Building Materials LLC", "+971 4 555 0101", "sales@alnoor.example", "Al Quoz Industrial 3, Dubai", "Rashid", t);

    const jvc = Number((d.prepare("SELECT id FROM mr_sites WHERE company_id=? AND code='JVC'").get(madar) as Row).id);
    const items: [string, string, string, number, number][] = [
      ["Cement OPC 50kg", "bag", "Cement", 20, 120],
      ["Steel rebar 12mm", "ton", "Steel", 2, 5],
      ["Plywood 18mm", "sheet", "Timber", 10, 0],
      ["Concrete vibrator", "pcs", "Tools", 0, 2],
    ];
    for (const [name, unit, cat, reorder, qty] of items) {
      const iid = Number(addItem.run(madar, name, unit, cat, reorder, t, cat === "Tools" ? 1 : 0).lastInsertRowid);
      if (qty > 0) addLedger.run(madar, iid, jvc, "opening", qty, "Opening stock (seed)", test, t);
    }
    d.exec("COMMIT");
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}
