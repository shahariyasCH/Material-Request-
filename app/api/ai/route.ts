import { currentCtx } from "@/lib/auth";
import { one } from "@/lib/db";
import { allowAsk, askAi, geminiStatus, type AiMsg } from "@/lib/ai";
import { canPage } from "@/lib/queries";

/** POST { messages }: one Ask AI question (read-only). POST { check: true }: test the Gemini key again. */
export async function POST(req: Request) {
  const ctx = await currentCtx();
  if (!ctx) return Response.json({ ok: false, message: "Sign in first." }, { status: 401 });
  if (!canPage(ctx.who, "ai")) return Response.json({ ok: false, message: "You do not have the AI Agents page. Ask the Owner/Admin." }, { status: 403 });
  const body = await req.json().catch(() => null);
  if (body?.check) return Response.json({ ok: true, status: await geminiStatus(true) });
  if (!allowAsk(ctx.who.id)) return Response.json({ ok: false, message: "That is a lot of questions this hour. Wait a while." }, { status: 429 });
  const messages: AiMsg[] = Array.isArray(body?.messages) ? body.messages.filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m?.text === "string").map((m: any) => ({ role: m.role, text: String(m.text).slice(0, 4000) })) : [];
  const company = String((await one<any>("SELECT name FROM companies WHERE id=?", ctx.cid))?.name || "the company");
  const out = await askAi(ctx.cid, company, messages);
  return Response.json(out, { status: out.ok ? 200 : 502 });
}
