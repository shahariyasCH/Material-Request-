"use client";
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { savePoAction } from "@/app/actions";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import { AGENT_NAME, UNITS, money, qtyFmt } from "@/lib/shared";
import { recommend, type Advice, type Quote } from "@/lib/price-pick";
import Combo from "./Combo";
import SupplierPicker, { type Sup } from "./SupplierPicker";
import WebSuppliers from "./WebSuppliers";
import { useKeepForm } from "./FormKeeper";

type Cand = { id: number; req_id: number; req_number: string; line_no: number; description: string; unit: string; approved_qty: number };
type Direct = { description: string; unit: string; qty: number | string; unit_price: number | string; item_id: number | null; has_expiry: boolean };
type Item = { id: number; name: string; unit: string };
const blank = (): Direct => ({ description: "", unit: "pcs", qty: "", unit_price: "", item_id: null, has_expiry: false });

export default function PoForm(props: {
  id?: number; siteId: number; sites: { id: number; name: string }[]; candidates: Cand[];
  suppliers: { mine: Sup[]; groups: Record<string, Sup[]> };
  header: Record<string, any>; selected: Record<number, { qty: number; unit_price: number }>; vatDefault: number;
  direct: Direct[]; items: Item[]; store: string;
  advice?: Record<string, Advice>; itemQuotes?: Record<number, Quote[]>; /** The server can search the internet (it has a Gemini key). */ web?: boolean;
}) {
  const router = useRouter();
  const [sel, setSel] = useState<Record<number, { on: boolean; qty: string; price: string }>>(() =>
    Object.fromEntries(props.candidates.map((c) => {
      const s = props.selected[c.id];
      return [c.id, { on: !!s, qty: String(s?.qty ?? c.approved_qty), price: String(s?.unit_price ?? "") }];
    })),
  );
  const [supplier, setSupplier] = useState<string>(props.header.supplier_id ? String(props.header.supplier_id) : "");
  const [newName, setNewName] = useState("");
  const [contact, setContact] = useState<string>(props.header.contact_person || "");
  const [autoContact, setAutoContact] = useState("");
  const [vat, setVat] = useState(String(props.header.vat_rate ?? props.vatDefault));
  const [direct, setDirect] = useState<Direct[]>(() => (props.direct.length ? props.direct : props.candidates.length ? [] : [blank()]));
  const updDirect = (i: number, patch: Partial<Direct>) => setDirect((d) => d.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const pickItem = (i: number, name: string) => {
    const it = props.items.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    updDirect(i, it ? { description: it.name, unit: it.unit, item_id: it.id } : { description: name, item_id: null });
  };
  const directLines = direct.filter((d) => d.description.trim() || String(d.qty) || String(d.unit_price))
    .map((d) => ({ description: d.description, unit: d.unit, qty: d.qty, unit_price: d.unit_price, item_id: d.item_id, has_expiry: d.has_expiry ? 1 : 0 }));
  const lines = [
    ...props.candidates.filter((c) => sel[c.id]?.on).map((c) => ({ request_line_id: c.id, qty: sel[c.id].qty, unit_price: sel[c.id].price })),
    ...directLines,
  ];
  const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unit_price) || 0), 0);
  const vatAmt = Math.round(total * (Number(vat) || 0)) / 100;
  const groups = useMemo(() => Object.entries(props.suppliers.groups), [props.suppliers.groups]);
  const supplierIdRef = useRef(0);
  // The LPO agent's advice: earlier prices per supplier, for the ticked lines (all lines while none is ticked) and stock items bought directly.
  const supOpts = useMemo(() => [
    ...props.suppliers.mine.map((s) => ({ value: String(s.id), sup: s })),
    ...groups.flatMap(([, list]) => list.map((s) => ({ value: `other:${s.id}`, sup: s }))),
  ], [props.suppliers.mine, groups]);
  const quotesOf = (c: Cand) => props.advice?.[String(c.id)]?.quotes ?? [];
  const directQuotes = (d: Direct) => (d.item_id ? props.itemQuotes?.[d.item_id] ?? [] : []);
  const ticked = props.candidates.filter((c) => sel[c.id]?.on);
  const forPick = [
    ...(ticked.length ? ticked : props.candidates).map((c) => ({ a: props.advice?.[String(c.id)] ?? { quotes: [] }, q: Number(sel[c.id]?.qty) || c.approved_qty })),
    ...direct.filter((d) => d.item_id).map((d) => ({ a: { quotes: directQuotes(d) }, q: Number(d.qty) || 1 })),
  ];
  const pick = recommend(forPick.map((x) => x.a), forPick.map((x) => x.q));
  const pickOpt = pick ? supOpts.find((o) => o.sup.id === pick.supplier_id) : undefined;
  const chosenId = supOpts.find((o) => o.value === supplier)?.sup.id;
  supplierIdRef.current = chosenId ?? 0;
  /** Fill the empty prices with what this supplier charged last time. */
  const fillPrices = (supId: number) => {
    setSel((s) => Object.fromEntries(Object.entries(s).map(([id, v]) => {
      const c = props.candidates.find((x) => x.id === Number(id));
      const q = c && v.on && !String(v.price).trim() ? quotesOf(c).find((x) => x.supplier_id === supId) : undefined;
      return [id, q ? { ...v, price: String(q.unit_price) } : v];
    })));
    setDirect((ds) => ds.map((d) => {
      const q = !String(d.unit_price).trim() ? directQuotes(d).find((x) => x.supplier_id === supId) : undefined;
      return q ? { ...d, unit_price: String(q.unit_price) } : d;
    }));
  };
  const chooseSupplier = (v: string, s?: Sup, typed?: string) => {
    setSupplier(v);
    if (v === "new") setNewName(typed || "");
    // fill the contact from the supplier, but never overwrite what was typed by hand
    if (!contact.trim() || contact === autoContact) {
      const c = s?.contact_person ? [s.contact_person, s.phone].filter(Boolean).join(" ") : "";
      setContact(c);
      setAutoContact(c);
    }
    if (s) fillPrices(s.id);
  };
  const cheapestNote = (qs: Quote[], a?: Advice) => qs[0]
    ? <div className="text-xs text-emerald-700">Cheapest before: {qs[0].supplier_name} · AED {money(qs[0].unit_price)} <span className="text-slate-500">({qs[0].po_number}, {qs[0].date}){qs[1] ? ` · next ${qs[1].supplier_name} AED ${money(qs[1].unit_price)}` : ""}</span></div>
    : a?.sameKind?.length ? <div className="text-xs text-slate-500">No price yet. {a.category} came from {a.sameKind.map((x) => x.supplier_name).join(", ")}</div> : null;
  const upd = (id: number, k: "on" | "qty" | "price", v: any) => setSel((s) => {
    const next = { ...s[id], [k]: v };
    // Ticked with a supplier already picked: its last price for this item, when the box is empty.
    if (k === "on" && v && !String(next.price).trim() && supplierIdRef.current) {
      const c = props.candidates.find((x) => x.id === id);
      const q = c && (props.advice?.[String(c.id)]?.quotes ?? []).find((x) => x.supplier_id === supplierIdRef.current);
      if (q) next.price = String(q.unit_price);
    }
    return { ...s, [id]: next };
  });
  // After an error the page comes back: put back the ticked lines, prices, supplier and everything typed.
  const keepKey = props.id ? `po:${props.id}` : `po:new:${props.siteId}`;
  const keep = useKeepForm(keepKey, () => ({ sel, supplier, newName, contact, vat, direct }), (s) => {
    setSel((now) => ({ ...now, ...Object.fromEntries(Object.entries(s.sel).filter(([id]) => id in now)) }));
    setSupplier(s.supplier); setNewName(s.newName); setContact(s.contact); setVat(s.vat); setDirect(s.direct);
  });
  const filled = (d: Direct) => !!(d.description.trim() || String(d.qty) || String(d.unit_price));

  return (
    <form action={savePoAction} onSubmit={keep} data-keep="own" data-keep-key={keepKey} className="space-y-4">
      {props.id && <input type="hidden" name="id" value={props.id} />}
      <input type="hidden" name="site_id" value={props.siteId} />
      <input type="hidden" name="lines_json" value={JSON.stringify(lines)} />

      <section className="card">
        <h2 className="card-title">Deliver to</h2>
        <div className="max-w-sm">
          <label className="label" htmlFor="site">Project / store (one PO delivers to one site)</label>
          <select id="site" className="input" value={props.siteId} disabled={!!props.id} onChange={(e) => router.push(`/pos/new?site=${e.target.value}`)}>
            {props.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
      </section>

      <section className="card overflow-x-auto">
        <h2 className="card-title">Lines “Approved – to buy”</h2>
        {!props.candidates.length ? <p className="text-sm text-slate-500">Nothing at this site is waiting to be bought. You can still buy items directly below.</p> : (
          <table className="tbl tbl-stack">
            <thead><tr><th></th><th>Request</th><th>Item</th><th>Approved</th><th>PO qty</th><th>Unit price (AED)</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {props.candidates.map((c) => {
                const s = sel[c.id];
                return (
                  <tr key={c.id} className={s.on ? "bg-indigo-50/50" : ""}>
                    <td><label className="flex items-center gap-2"><input type="checkbox" aria-label={`Add ${c.description}`} checked={s.on} onChange={(e) => upd(c.id, "on", e.target.checked)} /><span className="font-medium md:hidden">Add to this PO</span></label></td>
                    <td className="whitespace-nowrap">{c.req_number} · L{c.line_no}</td>
                    <td>{c.description}{cheapestNote(quotesOf(c), props.advice?.[String(c.id)])}</td>
                    <td className="whitespace-nowrap">{qtyFmt(c.approved_qty)} {c.unit}</td>
                    <td><input type="number" step="any" min="0.001" max={c.approved_qty} className="input w-24" disabled={!s.on} required={s.on} value={s.qty} onChange={(e) => upd(c.id, "qty", e.target.value)} aria-label="PO quantity" />
                      {s.on && Number(s.qty) > 0 && Number(s.qty) < c.approved_qty && <p role="status" className="mt-1 max-w-48 text-xs font-medium text-amber-700">Less than approved. The other {qtyFmt(c.approved_qty - Number(s.qty))} {c.unit} will not be bought: raise a new request for them.</p>}</td>
                    <td><input type="number" step="any" min="0.01" className="input w-28" disabled={!s.on} required={s.on} value={s.price} onChange={(e) => upd(c.id, "price", e.target.value)} aria-label={`Unit price of ${c.description}`} placeholder={s.on ? "Price" : ""} /></td>
                    <td className="text-right tabular-nums">{s.on ? money((Number(s.qty) || 0) * (Number(s.price) || 0)) : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2 className="card-title">Items bought directly (no request)</h2>
        <p className="card-sub">For stock, spares or urgent buys. When received they go into {props.store}.</p>
        <div className="space-y-3">
          {direct.map((d, i) => (
            <div key={i} className="grid grid-cols-2 items-end gap-3 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200 sm:grid-cols-[minmax(0,1fr)_7rem_6rem_7rem_6rem_auto]">
              <div className="col-span-2 sm:col-span-1">
                <label className="label" htmlFor={`d_desc_${i}`}>Item *</label>
                <Combo id={`d_desc_${i}`} options={props.items.map((it) => ({ value: it.name, note: it.unit }))} placeholder="Type or pick a stock item" required={filled(d)} value={d.description} onChange={(v) => pickItem(i, v)} />
                {d.item_id ? <p className="hint">Stock item</p> : d.description.trim() ? <p className="hint">New item: added to stock when received</p> : null}
                {cheapestNote(directQuotes(d))}
              </div>
              <div>
                <label className="label" htmlFor={`d_unit_${i}`}>Unit *</label>
                <select id={`d_unit_${i}`} className="input" value={d.unit} disabled={!!d.item_id} onChange={(e) => updDirect(i, { unit: e.target.value })}>
                  {UNITS.map((u) => <option key={u}>{u}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor={`d_qty_${i}`}>Qty *</label>
                <input id={`d_qty_${i}`} type="number" step="any" min="0.001" className="input" required={filled(d)} value={d.qty} onChange={(e) => updDirect(i, { qty: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor={`d_price_${i}`}>Unit price (AED) *</label>
                <input id={`d_price_${i}`} type="number" step="any" min="0.01" className="input" required={filled(d)} value={d.unit_price} onChange={(e) => updDirect(i, { unit_price: e.target.value })} />
              </div>
              <div className="text-right text-sm sm:pb-2">
                <div className="label sm:hidden">Amount</div>
                <span className="tabular-nums font-medium text-slate-900">{money((Number(d.qty) || 0) * (Number(d.unit_price) || 0))}</span>
              </div>
              <div className="col-span-2 flex items-center justify-between gap-3 sm:col-span-1 sm:pb-1">
                <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={d.has_expiry} onChange={(e) => updDirect(i, { has_expiry: e.target.checked })} />Shelf life</label>
                <button type="button" className="btn btn-sm btn-danger-ghost" aria-label={`Remove direct line ${i + 1}`} onClick={() => setDirect((x) => x.filter((_, j) => j !== i))}><Trash2 className="size-4" aria-hidden /></button>
              </div>
            </div>
          ))}
          <button type="button" className="btn btn-sm" onClick={() => setDirect((x) => [...x, blank()])}><Plus className="size-4" aria-hidden />Add item</button>
        </div>
      </section>

      {lines.length > 0 && (
        <section className="card">
          <dl className="ml-auto max-w-xs space-y-1 text-sm">
            <div className="flex justify-between"><dt className="text-slate-600">Total</dt><dd className="tabular-nums">AED {money(total)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-600">VAT {vat}%</dt><dd className="tabular-nums">AED {money(vatAmt)}</dd></div>
            <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold text-slate-900"><dt>Grand total</dt><dd className="tabular-nums">AED {money(total + vatAmt)}</dd></div>
          </dl>
        </section>
      )}

      <section className="card">
        <h2 className="card-title">Supplier &amp; terms</h2>
        {pick && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-emerald-50 p-4 ring-1 ring-emerald-200">
            <Sparkles className="size-5 shrink-0 text-emerald-700" aria-hidden />
            <p className="min-w-0 flex-1 text-sm text-emerald-900">
              <b>{AGENT_NAME} recommends {pick.supplier_name}</b>: cheapest for {pick.cheapest} of {pick.of} item(s) on earlier LPOs.
              {chosenId && chosenId !== pick.supplier_id ? <span className="block text-amber-800">The supplier picked below is not the cheapest one so far.</span> : null}
            </p>
            {pickOpt && chosenId !== pick.supplier_id && (
              <button type="button" className="btn btn-sm btn-primary" onClick={() => chooseSupplier(pickOpt.value, pickOpt.sup)}>Use {pick.supplier_name} and fill its prices</button>
            )}
          </div>
        )}
        <div className="mb-4"><WebSuppliers on={!!props.web} items={[
          ...(ticked.length ? ticked : direct.some((d) => d.description.trim()) ? [] : props.candidates).map((c) => ({ name: c.description, unit: c.unit, qty: Number(sel[c.id]?.qty) || c.approved_qty })),
          ...direct.filter((d) => d.description.trim()).map((d) => ({ name: d.description.trim(), unit: d.unit, qty: Number(d.qty) || 0 })),
        ]} /></div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="supsearch">Supplier *</label>
            <SupplierPicker
              mine={props.suppliers.mine}
              groups={groups}
              value={supplier}
              onChange={chooseSupplier}
            />
          </div>
          {supplier === "new" && (
            <div className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200 ring-inset sm:col-span-2 sm:grid-cols-2 lg:col-span-4 lg:grid-cols-4">
              <div className="text-sm font-medium text-slate-700 sm:col-span-2 lg:col-span-4">New supplier details <span className="font-normal text-slate-500">— saved to Suppliers when the PO is raised</span></div>
              <div><label className="label">New supplier name *</label><input name="new_supplier_name" className="input" required autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} /></div>
              <div><label className="label">Phone</label><input name="new_supplier_phone" className="input" /></div>
              <div><label className="label">Email</label><input name="new_supplier_email" type="email" className="input" /></div>
              <div><label className="label">TRN</label><input name="new_supplier_trn" className="input" /></div>
              <div className="sm:col-span-2 lg:col-span-4"><label className="label">Address</label><input name="new_supplier_address" className="input" /></div>
            </div>
          )}
          <div><label className="label" htmlFor="payment_terms">Payment terms</label><input id="payment_terms" name="payment_terms" className="input" defaultValue={props.header.payment_terms || ""} placeholder="e.g. 30 days PDC" /></div>
          <div><label className="label" htmlFor="delivery_date">Delivery date</label><input id="delivery_date" name="delivery_date" type="date" className="input" defaultValue={props.header.delivery_date || ""} /></div>
          <div><label className="label" htmlFor="contact_person">Contact person</label><textarea id="contact_person" name="contact_person" rows={2} className="input" placeholder="One per line, e.g. Francisca 0501859349" value={contact} onChange={(e) => setContact(e.target.value)} /></div>
          <div><label className="label" htmlFor="vat_rate">VAT rate %</label><input id="vat_rate" name="vat_rate" type="number" step="any" className="input" value={vat} onChange={(e) => setVat(e.target.value)} /></div>
          <div><label className="label" htmlFor="quotation_ref">Quotation reference</label><input id="quotation_ref" name="quotation_ref" className="input" defaultValue={props.header.quotation_ref || ""} /></div>
          <div><label className="label" htmlFor="quotation_date">Quotation date</label><input id="quotation_date" name="quotation_date" type="date" className="input" defaultValue={props.header.quotation_date || ""} /></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="notes">Notes</label><input id="notes" name="notes" className="input" defaultValue={props.header.notes || ""} /></div>
          <div className="sm:col-span-2 lg:col-span-4">
            <label className="label" htmlFor="cc_emails">CC (optional): copy of the LPO to</label>
            <input id="cc_emails" name="cc_emails" className="input" defaultValue={props.header.cc_emails || ""} placeholder="name@company.com, other@company.com" aria-describedby="cc_help" autoComplete="off" />
            <p id="cc_help" className="mt-1 text-xs text-slate-500">Up to 10 addresses, separated by commas. Each gets its own copy of the LPO when it goes to the supplier; the supplier does not see them. Not the supplier's address.</p>
          </div>
        </div>
      </section>
      <div className="form-actions flex flex-wrap justify-end gap-2">
        {(!props.id || props.header.status === "draft") && (
          <button className="btn" type="submit" name="draft" value="1" disabled={!lines.length}>Save as draft</button>
        )}
        {/* Lines from approved requests go straight to the supplier; a directly bought item needs the one purchase approval. */}
        <button className="btn btn-primary" type="submit" disabled={!lines.length}>{directLines.length
          ? (props.header.status === "draft" ? "Submit for purchase approval" : props.id ? "Save PO and send for purchase approval" : "Raise PO for purchase approval")
          : (props.header.status === "draft" ? "Submit and email to supplier" : props.id ? "Save and email LPO to supplier" : "Raise LPO and email to supplier")}</button>
      </div>
    </form>
  );
}
