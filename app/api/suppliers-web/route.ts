import { currentCtx } from "@/lib/auth";
import { aiReady, allowAsk, uaeSuppliers } from "@/lib/ai";
import { poCanEdit } from "@/lib/queries";

/** POST { item, unit, qty }: suppliers in the UAE from a live internet search, for people who buy or approve. Nothing is saved. */
export async function POST(req: Request) {
  const ctx = await currentCtx();
  if (!ctx) return Response.json({ message: "Sign in first." }, { status: 401 });
  if (!poCanEdit(ctx.who)) return Response.json({ message: "Only people who approve requests or raise LPOs can search suppliers." }, { status: 403 });
  const body = await req.json().catch(() => null);
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\s"]+/g, " ").trim().slice(0, max) : "");
  const item = text(body?.item, 120);
  if (!item) return Response.json({ message: "Choose an item first." }, { status: 400 });
  if (!aiReady()) return Response.json({ message: "The internet search is not switched on: the server has no Gemini key." }, { status: 503 });
  if (!allowAsk(ctx.who.id)) return Response.json({ message: "That is a lot of searches this hour. Wait a while." }, { status: 429 });
  const out = await uaeSuppliers(item, text(body?.unit, 20) || "pcs", Math.max(0, Number(body?.qty) || 0));
  if (out.error) return Response.json({ message: out.billing ? "Google refused the search. Web search works only when billing is switched on for the Gemini key (Google AI Studio → Billing). Use the Google link until then." : "The internet search gave no answer. Try again, or use the Google link." }, { status: 502 });
  return Response.json({ web: out });
}
