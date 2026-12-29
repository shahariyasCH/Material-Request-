// Tax invoices against an LPO: one for the whole order, or one per (part) delivery.
import { one } from "./db";
import { getPoLines, poDocs, poTotals } from "./queries";

/** "TI 1", "ti-1" and "TI-1" are the same number. */
const numberOf = (d: any) => String(d.doc_ref ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** What the LPO is worth, what has arrived of it, and what the tax invoices add up to (AED, VAT included). */
export function invoiceSums(lines: any[], docs: any[], vat: number) {
  // The same invoice sent twice (the driver's copy and the supplier's upload) counts once: by its number, or, when one
  // copy has no number, by its amount, unless the two are for different deliveries. A photo with neither is a copy of the
  // invoice of the same delivery, or else of one with an amount that is on no delivery yet (the supplier's own upload).
  const seen: { no: string; amount: number | null; grns: number[] }[] = [];
  const blank = (x: any) => Number(!numberOf(x)) + Number(!numberOf(x) && x.amount == null);
  const tax = docs.filter((x) => x.kind === "tax_invoice").sort((x, y) => blank(x) - blank(y) || x.id - y.id);
  for (const d of tax) {
    const no = numberOf(d), amount = d.amount == null ? null : Number(d.amount), grn = d.grn_id ? [Number(d.grn_id)] : [];
    const twin = blank(d) === 2 ? grn.length ? seen.find((x) => x.grns.includes(grn[0])) ?? seen.find((x) => x.amount != null && !x.grns.length) : undefined
      : seen.find((x) => (no ? x.no === no : amount != null && x.amount != null && Math.abs(x.amount - amount) < 0.005 && (!grn.length || !x.grns.length || x.grns.includes(grn[0]))));
    if (!twin) seen.push({ no, amount, grns: grn });
    else { twin.amount = amount ?? twin.amount; twin.grns.push(...grn); }
  }
  const known = seen.map((x) => x.amount).filter((x): x is number => x != null);
  return {
    total: poTotals(lines, vat).grand,
    delivered: poTotals(lines.map((l) => ({ qty: Number(l.received_qty), unit_price: Number(l.unit_price) })), vat).grand,
    invoiced: Math.round(known.reduce((t, x) => t + x, 0) * 100) / 100,
    count: seen.length, noAmount: seen.length - known.length,
  };
}

/** Where the tax invoices of an LPO stand. over: more than the LPO · not-come: the LPO is closed and more is invoiced than came · full · no-amount: read it from the invoice · done: all that came is invoiced · short: something that came is not · part: more to come. */
export function invoiceState(x: { total: number; delivered: number; invoiced: number; noAmount: number }, closed: boolean) {
  const more = (p: number, q: number) => p - q > 0.05;
  if (more(x.invoiced, x.total)) return "over";
  if (closed && more(x.invoiced, x.delivered)) return "not-come";
  if (!more(x.total, x.invoiced)) return "full";
  if (x.noAmount) return "no-amount";
  if (closed || !more(x.total, x.delivered)) return more(x.delivered, x.invoiced) ? "short" : "done";
  return "part";
}
export const INVOICE_STATE = {
  over: "More is invoiced than the LPO.", "not-come": "The LPO is closed and more is invoiced than was delivered.", full: "Fully invoiced.", "no-amount": "An amount is missing: read it from the invoice.",
  done: "Everything delivered is invoiced.", short: "Not everything delivered is invoiced yet.", part: "Part invoiced: more to come.",
};
export const poInvoiceSums = async (poId: number, vat: number) => invoiceSums(await getPoLines(poId), await poDocs(poId), vat);

/** One delivery: its number, what came, and its value at the LPO prices (VAT included). */
export async function grnValue(grnId: number, vat: number): Promise<{ number: string; items: string; value: number } | null> {
  const g = await one<any>(
    `SELECT g.number, COALESCE(GROUP_CONCAT(IF(gl.qty_received > 0, CONCAT(gl.qty_received + 0, ' ', pl.unit, ' ', pl.description), NULL) ORDER BY gl.id SEPARATOR ', '), 'nothing accepted') items, SUM(gl.qty_received * pl.unit_price) net
     FROM mr_grns g JOIN mr_grn_lines gl ON gl.grn_id=g.id JOIN mr_po_lines pl ON pl.id=gl.po_line_id WHERE g.id=? GROUP BY g.id`, grnId);
  return g ? { number: g.number, items: g.items, value: poTotals([{ qty: 1, unit_price: Number(g.net) }], vat).grand } : null;
}
