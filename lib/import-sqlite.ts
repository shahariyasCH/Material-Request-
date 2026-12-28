import fs from "node:fs";
import path from "node:path";
import type mysql from "mysql2/promise";
import { TABLES } from "./schema";
import { now } from "./time";

/** Columns renamed on the way to MySQL (KEY is a reserved word there). */
const RENAMED: Record<string, Record<string, string>> = {
  mr_settings: { key: "name" },
  mr_sequences: { key: "name" },
  mr_jobs: { key: "name" },
};

/**
 * Once, on the first start against MySQL: copy everything from the old SQLite file (DATA_DIR/mr.db) into the empty
 * MySQL database, keeping every id, in one transaction. Runs only while MySQL has no users at all, so it can never
 * mix with or overwrite MySQL data. The SQLite file is left as it is, as a backup. MR_IMPORT_SQLITE=0 turns it off.
 */
export async function importSqlite(p: mysql.Pool): Promise<string | null> {
  if (process.env.MR_IMPORT_SQLITE === "0") return null;
  const dataDir = process.env.MR_DATA_DIR || path.join(process.cwd(), "data");
  const file = process.env.MR_SQLITE_FILE || path.join(dataDir, "mr.db");
  if (!fs.existsSync(file)) return null;
  const [[u]] = (await p.query("SELECT COUNT(*) c FROM users")) as any;
  if (Number(u.c) > 0) return null;

  const { DatabaseSync } = await import(/* turbopackIgnore: true */ "node:sqlite");
  const src = new DatabaseSync(file, { readOnly: true });
  const c = await p.getConnection();
  const counts: string[] = [];
  try {
    const srcTables = new Set((src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((t) => String(t.name)));
    await c.query("SET FOREIGN_KEY_CHECKS=0");
    await c.beginTransaction();
    await c.query("DELETE FROM app_email_settings"); // the empty default row; the old one comes across
    for (const t of TABLES) {
      if (!srcTables.has(t)) continue;
      const [colRows] = (await c.query(
        "SELECT COLUMN_NAME name, DATA_TYPE type, IS_NULLABLE nullable FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?", [t],
      )) as any;
      const target = new Map<string, { type: string; nullable: boolean }>(
        (colRows as any[]).map((r) => [String(r.name), { type: String(r.type).toLowerCase(), nullable: r.nullable === "YES" }]),
      );
      const from = (src.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((r) => String(r.name));
      const pairs = from.map((f) => [f, RENAMED[t]?.[f] ?? f] as const).filter(([, to]) => target.has(to));
      if (!pairs.length) continue;
      const rows = src.prepare(`SELECT ${pairs.map(([f]) => `"${f}"`).join(", ")} FROM ${t}`).all() as any[];
      const numeric = (type: string) => ["int", "bigint", "smallint", "tinyint", "double", "float", "decimal"].includes(type);
      const values = rows.map((r) => pairs.map(([f, to]) => {
        const col = target.get(to)!;
        let v = r[f];
        if (typeof v === "bigint") v = Number(v);
        // SQLite let any value into any column; MySQL is strict about numbers.
        if (numeric(col.type) && typeof v === "string") v = v.trim() === "" || !Number.isFinite(Number(v)) ? (col.nullable ? null : 0) : Number(v);
        if (!numeric(col.type) && v !== null && v !== undefined && typeof v !== "string") v = String(v);
        return v ?? null;
      }));
      const cols = pairs.map(([, to]) => `\`${to}\``).join(", ");
      for (let i = 0; i < values.length; i += 200) {
        await c.query(`INSERT INTO \`${t}\` (${cols}) VALUES ?`, [values.slice(i, i + 200)]);
      }
      counts.push(`${t} ${values.length}`);
    }
    await c.query("INSERT IGNORE INTO app_email_settings (id) VALUES (1)");
    await c.query("INSERT INTO mr_jobs (name, ran_at) VALUES ('import:sqlite', ?) ON DUPLICATE KEY UPDATE ran_at=VALUES(ran_at)", [now()]);
    await c.commit();
  } catch (e) {
    await c.rollback().catch(() => {});
    throw e;
  } finally {
    await c.query("SET FOREIGN_KEY_CHECKS=1").catch(() => {});
    c.release();
    src.close();
  }
  const note = `Copied the old SQLite database (${path.basename(file)}) into MySQL: ${counts.join(", ")}.`;
  console.log(note);
  return note;
}
