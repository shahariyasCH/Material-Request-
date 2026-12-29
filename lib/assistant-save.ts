// Confirm on the chat: the draft is cleaned again against fresh data (never trusted from the phone),
// then saved through the same functions as the normal forms, with all their checks.
import * as mr from "@/lib/mr";
import { BusyError } from "@/lib/db";
import { MrError, positionOf, type Ctx } from "@/lib/queries";
import { MODES, canChat, cleanDraft, dataFor, isReady, missingFor, type Mode, type ReceiveDraft, type RequestDraft, type StockDraft } from "@/lib/assistant";
import type { LpoDraft } from "@/lib/chat-lpo";

/** The first sentence of a result ("Submitted as MRF-…"): the rest (email notes) is for the page, not to be read aloud. */
const first = (t: string | undefined, dflt: string) => (t || dflt).split(/(?<=\.)\s/)[0];

/** form: the filled-in request form, for the chat to show once it is sent. */
export type SaveOut = { ok: true; message: string; href: string; form?: string } | { ok: false; message: string; /** a draft was made all the same: not to be made twice */ saved?: true; href?: string; /** it may be saved: look first */ unsure?: true };

export async function saveChatDraft(ctx: Ctx, mode: Mode, raw: unknown): Promise<SaveOut> {
  if (!MODES.includes(mode)) return { ok: false, message: "Unknown chat." };
  if (!canChat(ctx.who, mode)) return { ok: false, message: "You do not have this page. Ask the Owner/Admin." };
  const data = await dataFor(mode, ctx.cid, ctx.who);
  const d = cleanDraft(mode, data, raw);
  const missing = missingFor(mode, data, d);
  if (!isReady(mode, d, missing)) return { ok: false, message: missing.length ? `Still needed: ${missing.join("; ")}.` : "There is nothing to save yet." };
  try {
    if (mode === "request") {
      const r = d as RequestDraft;
      const saved = await mr.saveDraft(ctx, null, {
        site_id: r.site_id, type: "mixed", required_by: r.required_by, delivery_location: r.delivery_location || "", notes: r.notes || "",
        requester_role: await positionOf(ctx.cid, ctx.who.id),
      }, r.lines.map((l) => ({ description: l.description, unit: l.unit, qty: l.qty, est_price: "", purpose: l.purpose || "", is_tool: l.is_tool ? "1" : "0" })));
      try {
        const sub = await mr.submitRequest(ctx, saved.id!);
        return { ok: true, message: first(sub.notice, "Request sent."), href: `/requests/${saved.id}`, form: `/print/request/${saved.id}` };
      } catch (e) {
        if (e instanceof MrError || e instanceof BusyError) return { ok: false, saved: true, href: `/requests/${saved.id}/edit`, message: `Saved as a draft, but not sent: ${e.message} Open it from Requests to finish.` };
        throw e;
      }
    }
    if (mode === "lpo") {
      // A draft LPO: the person checks it on the LPO page and sends it to the supplier from there.
      const p = d as LpoDraft;
      const res = await mr.createPo(ctx, {
        site_id: p.site_id, supplier_id: p.supplier_id, payment_terms: p.payment_terms || "", delivery_date: p.delivery_date || "", contact_person: "",
        quotation_ref: "", quotation_date: "", notes: p.notes || "", vat_rate: "", cc_emails: "",
      }, p.lines.map((l) => ({ request_line_id: l.request_line_id, qty: l.qty, unit_price: l.unit_price })), true);
      const number = (res.notice || "").match(/LPO-[\w-]+/)?.[0] || "the LPO";
      return { ok: true, message: `Saved as draft ${number}. Open it, check it, then press Submit to send it to the supplier.`, href: `/pos/${res.id}`, form: `/print/po/${res.id}` };
    }
    if (mode === "receive") {
      const r = d as ReceiveDraft;
      const res = await mr.receive(ctx, r.po_id!, { location: r.location, dn_ref: r.dn_ref || "", photo: null }, r.lines.map((l) => ({
        po_line_id: l.po_line_id, qty: l.qty ?? "", rejected: l.rejected ?? "", reject_reason: l.reject_reason || "", batch_date: l.batch_date || "", expiry_date: l.expiry_date || "",
      })));
      return { ok: true, message: `${first(res.notice, "Goods received.")} Did the driver give you a tax invoice? Open the LPO and tap “Add tax invoice”.`, href: `/pos/${r.po_id}` };
    }
    const s = d as StockDraft;
    const res = await mr.stockMove(ctx, { item_id: s.item_id, site_id: s.site_id, kind: s.kind, qty: s.qty, reason: s.reason, unit: s.unit });
    return { ok: true, message: first(res.notice, "Stock changed."), href: "/stock" };
  } catch (e) {
    if (e instanceof MrError) return { ok: false, message: e.message };
    throw e;
  }
}
