import { currentCtx } from "@/lib/auth";
import { pushCount, pushPublicKey, removeSub, saveSub, sendPush, validSub } from "@/lib/push";

/** Only from the app's own pages. */
function sameOrigin(req: Request): boolean {
  const o = req.headers.get("origin");
  if (!o) return true;
  try { return new URL(o).host === (req.headers.get("x-forwarded-host") || req.headers.get("host")); } catch { return false; }
}

/** The public key the phone needs to turn notifications on, and how many phones this person has on. */
export async function GET() {
  const ctx = await currentCtx();
  if (!ctx) return Response.json({ ok: false, message: "Sign in first." }, { status: 401 });
  return Response.json({ ok: true, key: await pushPublicKey(), phones: await pushCount(ctx.who.id) });
}

/** subscribe (this phone on), unsubscribe (this phone off), test (a notification to all my phones now). */
export async function POST(req: Request) {
  const ctx = await currentCtx();
  if (!ctx) return Response.json({ ok: false, message: "Sign in first." }, { status: 401 });
  if (!sameOrigin(req)) return Response.json({ ok: false, message: "Not allowed." }, { status: 403 });
  const b: any = await req.json().catch(() => ({}));
  if (b.action === "subscribe") {
    const sub = validSub(b.sub);
    if (!sub) return Response.json({ ok: false, message: "This phone sent a notification address the app cannot use." }, { status: 400 });
    await saveSub(ctx.who.id, sub, typeof b.device === "string" ? b.device : "");
    // Turning on says hello; the silent re-check when the app opens does not.
    const n = b.quiet ? 0 : await sendPush([ctx.who.id], { title: "Notifications are on", body: "You will get approvals and updates on this phone.", url: "/home", tag: "push-on" });
    return Response.json({ ok: true, sent: n });
  }
  if (b.action === "unsubscribe") {
    if (typeof b.endpoint === "string") await removeSub(ctx.who.id, b.endpoint);
    return Response.json({ ok: true });
  }
  if (b.action === "test") {
    const n = await sendPush([ctx.who.id], { title: "Test notification", body: `Hello ${ctx.who.name.split(" ")[0]}, notifications work on this phone.`, url: "/home", tag: "push-test" });
    return Response.json({ ok: n > 0, sent: n, message: n ? `Sent to ${n} phone(s).` : "No phone has notifications on for you yet." });
  }
  return Response.json({ ok: false, message: "Unknown action." }, { status: 400 });
}
