// One time only, asked for by the owner at the go-live (29 Dec 2026): the stock history goes, the stock itself stays.
// It does nothing unless the file DATA_DIR/clear-stock-history.json was put on the server by hand, and never runs twice.
// Every item keeps, in every store, one line with what it holds now ("start"); the lists of movements leave that line out.
// Requests, LPOs, deliveries, things given out (also tools that are still out) and complaints are not touched.
import fs from "node:fs";
import path from "node:path";
import { sqlDump } from "./backup";
import { DATA_DIR, all, one, run, tx, val } from "./db";
import { now } from "./time";

const JOB = "clear:stock-history-2026-12-29";
const MARKER = path.join(DATA_DIR, "clear-stock-history.json");

type Held = { company_id: number; item_id: number; site_id: number; q: number };
const held = async () => (await all<any>("SELECT company_id, item_id, site_id, SUM(qty) q FROM mr_stock_ledger GROUP BY company_id, item_id, site_id ORDER BY company_id, item_id, site_id"))
  .map((h): Held => ({ ...h, q: Math.round(Number(h.q) * 1e6) / 1e6 })).filter((h) => h.q !== 0);

export async function clearStockHistory(): Promise<string | null> {
  if (!fs.existsSync(MARKER)) return null;
  fs.renameSync(MARKER, `${MARKER}.taken`); // two runs at once: only one gets it
  if (await one("SELECT 1 FROM mr_jobs WHERE name=?", JOB)) return "already done once: nothing removed";
  const dir = path.join(DATA_DIR, "before-stock-history");
  fs.mkdirSync(dir, { recursive: true });
  const dump = await sqlDump(), file = path.join(dir, `mr-${now().replace(/[: ]/g, "-")}.sql.gz`);
  fs.writeFileSync(file, dump);
  if (dump.length < 1000 || fs.statSync(file).size !== dump.length) throw new Error("the backup was not written: nothing removed");
  const out = await tx(async () => {
    const before = await held();
    const movements = (await run("DELETE FROM mr_stock_ledger")).changes;
    for (const h of before) await run(
      "INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, ref_type, created_at) VALUES (?,?,?,'opening',?,'Stock at the start','start',?)",
      h.company_id, h.item_id, h.site_id, h.q, now());
    const activity = (await run("DELETE FROM mr_history WHERE entity='stock'")).changes;
    if (JSON.stringify(await held()) !== JSON.stringify(before)) throw new Error("the stock would have changed: nothing removed");
    await run("INSERT INTO mr_jobs (name, ran_at) VALUES (?,?)", JOB, now());
    return { movements, activity, amounts: before.length };
  });
  const shown = Number(await val("SELECT COUNT(*) FROM mr_stock_ledger WHERE ref_type IS NULL OR ref_type<>'start'"));
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ at: now(), backup: path.basename(file), removed: out, movementsLeft: shown, stock: await held() }));
  return `stock history removed: ${out.movements} movements, ${out.activity} notes; ${out.amounts} stock amounts unchanged`;
}
