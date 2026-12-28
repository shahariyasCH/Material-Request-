import { currentCtx } from "@/lib/auth";
import { MODES, allowTurn, canChat, chatTurn, cleanDraft, dataFor, emptyDraft, trimHistory, type Mode } from "@/lib/assistant";

/** POST { mode, messages, draft }: one chat turn. Returns the helper's reply and the cleaned draft; saves nothing. */
export async function POST(req: Request) {
  const ctx = await currentCtx();
  if (!ctx) return Response.json({ ok: false, message: "Sign in first." }, { status: 401 });
  const body = await req.json().catch(() => null);
  const mode = body?.mode as Mode;
  if (!MODES.includes(mode)) return Response.json({ ok: false, message: "Unknown chat." }, { status: 400 });
  if (!canChat(ctx.who, mode)) return Response.json({ ok: false, message: "You do not have this page. Ask the Owner/Admin." }, { status: 403 });
  if (!allowTurn(ctx.who.id)) return Response.json({ ok: false, message: "That is a lot of messages this hour. Wait a while, or use the normal form." }, { status: 429 });
  const data = await dataFor(mode, ctx.cid, ctx.who);
  const draft = body?.draft ? cleanDraft(mode, data, body.draft) : emptyDraft(mode);
  const out = await chatTurn(mode, data, trimHistory(body?.messages), draft);
  return Response.json(out, { status: out.ok ? 200 : 502 });
}
