import { currentCtx } from "@/lib/auth";
import { run } from "@/lib/db";
import { dnReaderReady, readDeliveryNote } from "@/lib/dnreader";
import { getPo, getPoLines, keepsSite } from "@/lib/queries";
import { now } from "@/lib/time";

const TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/** POST a delivery-note photo for a PO; returns the quantities read from it, for the receive form to fill in. */
export async function POST(req: Request) {
  const ctx = await currentCtx();
  if (!ctx) return Response.json({ ok: false, message: "Sign in first." }, { status: 401 });
  if (!dnReaderReady()) return Response.json({ ok: false, message: "Reading photos is not set up on this server." }, { status: 503 });
  const fd = await req.formData();
  const po = await getPo(Number(fd.get("po_id")), ctx.cid);
  if (!po) return Response.json({ ok: false, message: "PO not found." }, { status: 404 });
  if (!keepsSite(ctx.who, po.site_id)) return Response.json({ ok: false, message: "Only the store keeper of the PO's site, or a manager, can receive." }, { status: 403 });
  const file = fd.get("photo");
  if (!(file instanceof File) || !file.size) return Response.json({ ok: false, message: "Take or pick a photo of the delivery note first." }, { status: 400 });
  const type = TYPES.find((t) => t === file.type);
  if (!type) return Response.json({ ok: false, message: "Use a JPG, PNG or WebP photo." }, { status: 400 });
  if (file.size > 5 * 1024 * 1024) return Response.json({ ok: false, message: "The photo is too large (over 5 MB)." }, { status: 400 });
  const lines = (await getPoLines(po.id))
    .map((l: any) => ({ id: l.id, description: l.description, unit: l.unit, qty_left: Number(l.qty) - Number(l.received_qty) }))
    .filter((l) => l.qty_left > 0);
  const out = await readDeliveryNote(Buffer.from(await file.arrayBuffer()), type, { number: po.number, supplier: po.supplier_name }, lines);
  await run("INSERT INTO mr_history (company_id, entity, entity_id, ref, action, note, user_id, created_at) VALUES (?,?,?,?,?,?,?,?)",
    ctx.cid, "po", po.id, po.number, "Delivery note photo read", out.ok ? `${out.reading.lines.length} line(s) matched` : out.message, ctx.who.id, now());
  return Response.json(out, { status: out.ok ? 200 : 502 });
}
