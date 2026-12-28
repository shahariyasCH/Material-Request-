// Live updates: one short text that changes whenever anything happens in a company
// (every step writes to the history; stock movements to the ledger), whether it came from
// the app, an email button or an automatic reminder. Open pages compare it every few seconds.
import { one } from "./db";

export async function liveVersion(cid: number): Promise<string> {
  const r = (await one<any>(
    `SELECT (SELECT COALESCE(MAX(id),0) FROM mr_history WHERE company_id=?) h,
            (SELECT COALESCE(MAX(id),0) FROM mr_stock_ledger WHERE company_id=?) s`, cid, cid))!;
  return `${cid}.${r.h}.${r.s}`;
}
