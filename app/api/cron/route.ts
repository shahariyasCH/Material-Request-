import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, db } from "@/lib/db";
import { runAutomation } from "@/lib/automation";

export const dynamic = "force-dynamic";

const KEEP_BACKUPS = 14;

/** A copy of the database once a day, in DATA_DIR/backups (the last 14 are kept). Safe while the app runs. */
function dailyBackup(): string | null {
  const dir = path.join(DATA_DIR, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `mr-${new Date().toISOString().slice(0, 10)}.db`);
  if (fs.existsSync(file)) return null;
  db().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = fs.readdirSync(dir).filter((f) => /^mr-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -KEEP_BACKUPS);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return path.basename(file);
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * For a server scheduler (e.g. Hostinger cron every 15 minutes) when the app cannot keep its own timer running:
 *   curl -s "https://<app>/api/cron?key=<CRON_SECRET>"
 * Runs the automatic reminders (lib/automation.ts) and the daily database backup. Off (404) unless CRON_SECRET is set.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const key = new URL(req.url).searchParams.get("key") || "";
  if (secret.length < 16 || !same(key, secret)) return new Response("Not found", { status: 404 });
  const out: { done: string[]; backup?: string | null; error?: string } = { done: [] };
  try {
    out.done = runAutomation();
    out.backup = dailyBackup();
  } catch (e) {
    console.error("[cron] failed:", e);
    out.error = e instanceof Error ? e.message : String(e);
  }
  return Response.json(out, { status: out.error ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}
