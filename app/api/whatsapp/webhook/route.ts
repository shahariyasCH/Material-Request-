// Meta's WhatsApp webhook: incoming messages and delivery reports for the business number (lib/wa-bot.ts).
// GET is Meta's one-time check of the address (the verify token); every POST must carry Meta's signature made with the
// app secret, so nobody else can fake a message or a button tap.
import crypto from "node:crypto";
import { handleWebhook } from "@/lib/wa-bot";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const want = process.env.WHATSAPP_VERIFY_TOKEN;
  if (want && u.searchParams.get("hub.mode") === "subscribe" && u.searchParams.get("hub.verify_token") === want) {
    return new Response(u.searchParams.get("hub.challenge") || "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
}

export async function POST(req: Request) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return new Response("Not set up", { status: 503 });
  const raw = await req.text();
  const got = Buffer.from(req.headers.get("x-hub-signature-256") || "");
  const want = Buffer.from(`sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return new Response("Bad signature", { status: 401 });
  try {
    await handleWebhook(JSON.parse(raw));
  } catch (e) {
    console.error("[whatsapp] webhook", e);
  }
  // Always 200 once the signature is right: Meta keeps re-sending anything else.
  return new Response("ok", { status: 200 });
}
