import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import mysql from "mysql2/promise";
import { all, one, DATA_DIR } from "./db";
import { TABLES } from "./schema";

const KEEP = 14;
const NAME = /^mr-\d{4}-\d{2}-\d{2}\.sql\.gz$/;

/** Rows read at a time. An email can be several MB, so those come a few at a time. */
const page = (table: string) => (table === "mr_mail_log" ? 5 : 100);
/** Rows in one INSERT. Each email gets its own: MySQL refuses a statement over its packet limit (often 16 MB) when restoring. */
const perInsert = (table: string) => (table === "mr_mail_log" ? 1 : 100);

/** The rows of a table, a page at a time, so a big table is never in memory whole. */
async function* pages(t: string, byId: boolean): AsyncGenerator<any[]> {
  const size = page(t);
  if (!byId) {
    // The few tables without a running number are small.
    const rows = await all<any>(`SELECT * FROM \`${t}\``);
    for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
    return;
  }
  for (let last = 0; ;) {
    const rows = await all<any>(`SELECT * FROM \`${t}\` WHERE id > ? ORDER BY id LIMIT ?`, last, size);
    if (rows.length) yield rows;
    if (rows.length < size) return;
    last = Number(rows[rows.length - 1].id);
  }
}

async function* dumpLines(): AsyncGenerator<string> {
  yield `-- Procurement backup ${new Date().toISOString()}\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\n`;
  for (const t of TABLES) {
    const def = await one<any>(`SHOW CREATE TABLE \`${t}\``);
    if (!def) continue;
    const create = String(def["Create Table"]);
    yield `\nDROP TABLE IF EXISTS \`${t}\`;\n${create};\n`;
    for await (const chunk of pages(t, /^\s*`id` [^\n]*AUTO_INCREMENT/m.test(create))) {
      const cols = Object.keys(chunk[0]);
      for (let i = 0; i < chunk.length; i += perInsert(t))
        yield `${mysql.format(`INSERT INTO ?? (${cols.map(() => "??").join(", ")}) VALUES ?;`, [t, ...cols, chunk.slice(i, i + perInsert(t)).map((r) => cols.map((c) => r[c]))])}\n`;
    }
  }
  yield "\nSET FOREIGN_KEY_CHECKS=1;\n";
}

/**
 * The whole database as SQL (table definitions + rows), gzipped. Restore it into an empty MySQL database with
 * phpMyAdmin (Import) or `mysql < file`. Tables come parents first and foreign keys are off while it loads.
 */
export async function sqlDump(): Promise<Buffer> {
  const out: Buffer[] = [];
  await pipeline(Readable.from(dumpLines(), { highWaterMark: 1 }), zlib.createGzip(), async (gz) => { for await (const b of gz) out.push(b as Buffer); });
  return Buffer.concat(out);
}

/** Once a day: DATA_DIR/backups/mr-YYYY-MM-DD.sql.gz, keeping the last 14. Returns the file name, or null if today's exists. */
export async function dailyBackup(): Promise<string | null> {
  const dir = path.join(DATA_DIR, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const name = `mr-${new Date().toISOString().slice(0, 10)}.sql.gz`;
  const file = path.join(dir, name);
  if (fs.existsSync(file)) return null;
  // Written bit by bit, never whole in memory, under a name of its own (two runs at once do not mix) until it is complete.
  const tmp = `${file}.${process.pid}-${Date.now()}.part`;
  try {
    await pipeline(Readable.from(dumpLines(), { highWaterMark: 1 }), zlib.createGzip(), fs.createWriteStream(tmp));
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  const old = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().slice(0, -KEEP);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  // Half a backup, left when the app was stopped while writing it.
  for (const f of fs.readdirSync(dir)) if (/^mr-.*\.part$/.test(f) && Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 86400_000) fs.rmSync(path.join(dir, f), { force: true });
  return name;
}
