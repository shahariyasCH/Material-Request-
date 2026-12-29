import crypto from "node:crypto";
import { runAutomation } from "@/lib/automation";
import { dailyBackup } from "@/lib/backup";
import { clearOldMail, retryMail } from "@/lib/mail";
import { clearStockHistory } from "@/lib/stock-history";

export const dynamic = "force-dynamic";

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * For a server scheduler (e.g. Hostinger cron every 15 minutes) when the app cannot keep its own timer running:
 *   curl -s "https://<app>/api/cron?key=<CRON_SECRET>"
 * Sends emails again that are still waiting (lib/mail.ts), runs the automatic reminders (lib/automation.ts) and makes the
 * daily database backup (DATA_DIR/backups, last 14 kept). After the backup, old sent emails are emptied to save space.
 * Off (404) unless CRON_SECRET is set.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET || "";
  const key = new URL(req.url).searchParams.get("key") || "";
  if (secret.length < 16 || !same(key, secret)) return new Response("Not found", { status: 404 });
  const out: { done: string[]; mail?: string[]; backup?: string | null; stock?: string; error?: string } = { done: [] };
  // Each job on its own: trouble in one must not stop the others.
  const step = async (name: string, job: () => Promise<void>) => {
    try { await job(); } catch (e) {
      console.error(`[cron] ${name} failed:`, e);
      out.error = [out.error, `${name}: ${e instanceof Error ? e.message : String(e)}`].filter(Boolean).join(" · ");
    }
  };
  await step("stock history", async () => { const r = await clearStockHistory(); if (r) out.stock = r; }); // asked for once
  await step("emails", async () => { out.mail = await retryMail(); });
  await step("reminders", async () => { out.done = await runAutomation(); });
  await step("backup", async () => {
    out.backup = await dailyBackup();
    if (out.backup) await clearOldMail(); // only once today's backup holds them
  });
  return Response.json(out, { status: out.error ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}
