import crypto from "node:crypto";
import { runAutomation } from "@/lib/automation";
import { dailyBackup } from "@/lib/backup";

export const dynamic = "force-dynamic";

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * For a server scheduler (e.g. Hostinger cron every 15 minutes) when the app cannot keep its own timer running:
 *   curl -s "https://<app>/api/cron?key=<CRON_SECRET>"
 * Runs the automatic reminders (lib/automation.ts) and the daily database backup (DATA_DIR/backups, last 14 kept).
 * Off (404) unless CRON_SECRET is set.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const key = new URL(req.url).searchParams.get("key") || "";
  if (secret.length < 16 || !same(key, secret)) return new Response("Not found", { status: 404 });
  const out: { done: string[]; backup?: string | null; error?: string } = { done: [] };
  try {
    out.done = await runAutomation();
    out.backup = await dailyBackup();
  } catch (e) {
    console.error("[cron] failed:", e);
    out.error = e instanceof Error ? e.message : String(e);
  }
  return Response.json(out, { status: out.error ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}
