// Shared setup for unit tests. Import it FIRST in every test file:  import { ... } from "./_setup";
// It points the app at a fresh, empty MySQL database of its own (seeded with the demo companies and users on first
// use) and a temp folder for uploads, and turns real email off, so a test can never touch real data or send mail.
//
// The test database server comes from MR_TEST_DATABASE_URL (mysql://user:pass@host:3306, no database name), or from
// the file .env.test.local in the project folder. The user needs CREATE/DROP on databases named mr_t_*.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before } from "node:test";
import mysql from "mysql2/promise";

export const TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "mr-unit-"));
process.env.MR_DATA_DIR = TEST_DIR;
process.env.SMTP_HOST = "";
process.env.MR_MAIL_TEST_TO = "";
process.env.APP_URL = "http://localhost:3999";
process.env.MR_IMPORT_SQLITE = "0";
process.env.MR_AGENTS_DEFAULT = "0"; // agents off unless a test switches them on (tests/unit/agents.test.ts)
process.on("exit", () => { try { fs.rmSync(TEST_DIR, { recursive: true, force: true }); } catch {} });

/** mysql://user:pass@host:port for the test server. */
export function testServerUrl(): string {
  if (process.env.MR_TEST_DATABASE_URL) return process.env.MR_TEST_DATABASE_URL;
  const file = path.join(process.cwd(), ".env.test.local");
  const line = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith("MR_TEST_DATABASE_URL=")) : undefined;
  if (!line) throw new Error("Set MR_TEST_DATABASE_URL (mysql://user:pass@127.0.0.1:3306) or put it in .env.test.local");
  return line.slice("MR_TEST_DATABASE_URL=".length).trim();
}
const server = new URL(testServerUrl());
process.env.DB_HOST = server.hostname;
process.env.DB_PORT = server.port || "3306";
process.env.DB_USER = decodeURIComponent(server.username);
process.env.DB_PASSWORD = decodeURIComponent(server.password);
delete process.env.DATABASE_URL;

const prefix = `mr_t_${process.pid}_${Math.random().toString(36).slice(2, 7)}`;
let current: string | null = null;
let n = 0;

async function admin<T>(fn: (c: mysql.Connection) => Promise<T>): Promise<T> {
  const c = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD });
  try { return await fn(c); } finally { await c.end(); }
}

/** Drop a test database (only ever one named mr_t_*). */
export async function dropTestDb(name: string) {
  if (!/^mr_t_[a-z0-9_]+$/.test(name)) throw new Error(`Not a test database: ${name}`);
  await admin((c) => c.query(`DROP DATABASE IF EXISTS \`${name}\``));
}

/** Phone notifications and WhatsApp messages started by the last test finish before its database closes. */
async function settle() {
  const [{ pushIdle }, { waIdle }] = await Promise.all([import("../../lib/push"), import("../../lib/whatsapp")]);
  await Promise.all([pushIdle(), waIdle()]).catch(() => {});
}

/** Fresh, empty database: the next query creates the tables and the demo data again. Returns its name. */
export async function freshDb(label = "db"): Promise<string> {
  const { closeDb } = await import("../../lib/db");
  await settle();
  await closeDb();
  if (current) {
    // Emptying the tables is much faster than making 26 new ones; ids start at 1 again, as in a new database.
    const name = current;
    await admin(async (c) => {
      await c.query(`USE \`${name}\``);
      await c.query("SET FOREIGN_KEY_CHECKS=0");
      const [rows] = (await c.query("SELECT TABLE_NAME t, AUTO_INCREMENT ai FROM information_schema.TABLES WHERE TABLE_SCHEMA=?", [name])) as any;
      for (const r of rows) {
        await c.query(`DELETE FROM \`${r.t}\``);
        if (r.ai !== null && Number(r.ai) > 1) await c.query(`ALTER TABLE \`${r.t}\` AUTO_INCREMENT=1`);
      }
    });
    return name;
  }
  const name = `${prefix}_${++n}_${label.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 20)}`;
  await admin(async (c) => {
    await c.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);
  });
  current = name;
  process.env.DB_NAME = name;
  return name;
}

const extra: string[] = [];
/** Another empty test database, for a child process to use (DB_NAME); dropped after the file. */
export async function extraDb(label = "x"): Promise<string> {
  const name = `${prefix}_x${++n}_${label.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 20)}`;
  await admin((c) => c.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`));
  extra.push(name);
  return name;
}
/** Rows from a query on any test database, without touching the app's own connections. */
export async function queryDb<T = any>(name: string, sql: string, ...params: unknown[]): Promise<T[]> {
  return admin(async (c) => { await c.query(`USE \`${name}\``); return (await c.query(sql, params))[0] as T[]; });
}

let first: Promise<string> | null = null;
/** The file's database, made on first use (a file's own before() hook can run before this module's). */
export async function ensureDb(): Promise<void> {
  if (current) return;
  first ??= freshDb("file");
  await first;
}
// Before the first test of the file: a database of its own, for files that never ask for a fresh one.
before(ensureDb);

// After the last test of the file: close the connections and drop the database, so the process can end.
after(async () => {
  const { closeDb } = await import("../../lib/db");
  await settle();
  await closeDb();
  if (current) await dropTestDb(current).catch(() => {});
  for (const x of extra) await dropTestDb(x).catch(() => {});
});

/** Signed-in context for a seeded user, as the app builds it. Default company: Madar Alwadi. */
export async function helpers() {
  await ensureDb();
  const { val } = await import("../../lib/db");
  const q = await import("../../lib/queries");
  const { daysFromToday } = await import("../../lib/time");
  const company = async (name: string) => Number(await val("SELECT id FROM companies WHERE name=?", name));
  const madar = await company("Madar Alwadi");
  const uid = async (email: string) => Number(await val("SELECT id FROM users WHERE email=?", email));
  const ctx = async (email: string, cid = madar): Promise<import("../../lib/queries").Ctx> => ({ cid, who: (await q.loadWho(await uid(email), cid))! });
  const site = async (code: string, cid = madar) => Number(await val("SELECT id FROM mr_sites WHERE company_id=? AND code=?", cid, code));
  const item = async (name: string, cid = madar) => Number(await val("SELECT id FROM mr_items WHERE company_id=? AND name=?", cid, name));
  const jvc = await site("JVC");
  /** A request header for the JVC site (pass site_id to change it). */
  const header = (o: Record<string, unknown> = {}) => ({ site_id: jvc, type: "material", required_by: `${daysFromToday(3)}T09:00`, delivery_location: "Gate 2", ...o });
  return {
    company, madar, uid, ctx, site, item, header, jvc,
    TEST: "shahariyaschatheri10@gmail.com",
    test: async () => await ctx("shahariyaschatheri10@gmail.com"),
    eng: async () => await ctx("engineer@demo.local"),
    store: async () => await ctx("store@demo.local"),
    coord: async () => await ctx("coordinator@demo.local"),
    buyer: async () => await ctx("purchase@demo.local"),
    acc: async () => await ctx("accounts@demo.local"),
  };
}

/**
 * Assert that fn fails with the app's rule error (MrError) whose message matches re. Always `await refuses(...)`.
 * The class is matched by identity OR by name: a file that imports lib statically can end up with a second copy
 * of the class from this helper's dynamic import, and that must not turn a real refusal into a failure.
 */
export async function refuses(fn: () => unknown, re: RegExp) {
  const { MrError } = await import("../../lib/queries");
  const assert = (await import("node:assert/strict")).default;
  await assert.rejects(async () => { await fn(); }, (e: unknown) =>
    (e instanceof MrError || (e instanceof Error && e.constructor?.name === "MrError")) && re.test((e as Error).message));
}
