import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import mysql from "mysql2/promise";
import { all, one, DATA_DIR } from "./db";
import { TABLES } from "./schema";

const KEEP = 14;
const NAME = /^mr-\d{4}-\d{2}-\d{2}\.sql\.gz$/;

/**
 * The whole database as SQL (table definitions + rows), gzipped. Restore it into an empty MySQL database with
 * phpMyAdmin (Import) or `mysql < file`. Tables come parents first and foreign keys are off while it loads.
 */
export async function sqlDump(): Promise<Buffer> {
  const out: string[] = [
    `-- Procurement backup ${new Date().toISOString()}`,
    "SET NAMES utf8mb4;",
    "SET FOREIGN_KEY_CHECKS=0;",
  ];
  for (const t of TABLES) {
    const def = await one<any>(`SHOW CREATE TABLE \`${t}\``);
    if (!def) continue;
    out.push("", `DROP TABLE IF EXISTS \`${t}\`;`, `${def["Create Table"]};`);
    const rows = await all<any>(`SELECT * FROM \`${t}\``);
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const cols = Object.keys(chunk[0]);
      out.push(mysql.format(`INSERT INTO ?? (${cols.map(() => "??").join(", ")}) VALUES ?;`, [t, ...cols, chunk.map((r) => cols.map((c) => r[c]))]));
    }
  }
  out.push("", "SET FOREIGN_KEY_CHECKS=1;", "");
  return zlib.gzipSync(out.join("\n"));
}

/** Once a day: DATA_DIR/backups/mr-YYYY-MM-DD.sql.gz, keeping the last 14. Returns the file name, or null if today's exists. */
export async function dailyBackup(): Promise<string | null> {
  const dir = path.join(DATA_DIR, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const name = `mr-${new Date().toISOString().slice(0, 10)}.sql.gz`;
  const file = path.join(dir, name);
  if (fs.existsSync(file)) return null;
  const tmp = `${file}.part`;
  fs.writeFileSync(tmp, await sqlDump());
  fs.renameSync(tmp, file);
  const old = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().slice(0, -KEEP);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return name;
}
