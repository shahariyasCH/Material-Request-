import { Suspense } from "react";
import type { Metadata } from "next";
import { FileCheck2, FileText, Receipt, Upload } from "lucide-react";
import { supplierUploadAction } from "@/app/actions";
import { all, one } from "@/lib/db";
import { poByToken, SUPPLIER_DOC_KINDS } from "@/lib/mr";
import { getPoLines, poTotals } from "@/lib/queries";
import { money, qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime } from "@/lib/time";
import { Flash } from "@/components/ui";
import BusyFeedback from "@/components/BusyFeedback";
import FormKeeper from "@/components/FormKeeper";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Upload invoices", robots: { index: false, follow: false } };

/**
 * The supplier's page for one LPO (Accounts agent): no sign-in, the private link in the LPO email is the permission.
 * It shows the LPO the supplier already has, what they sent so far, and two uploads: proforma invoice and tax invoice.
 */
export default async function SupplierUpload({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string>> }) {
  const { token } = await params;
  const sp = await searchParams;
  const po = await poByToken(token);
  if (!po) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16">
        <div className="card text-center">
          <h1 className="text-lg font-semibold text-slate-900">This link is not valid any more</h1>
          <p className="mt-2 text-sm text-slate-600">The LPO may have been cancelled or the link was changed. Please reply to the LPO email with your invoice instead.</p>
        </div>
      </main>
    );
  }
  const company = await one<{ name: string }>("SELECT name FROM companies WHERE id=?", po.company_id);
  const lines = await getPoLines(po.id);
  const t = poTotals(lines, Number(po.vat_rate));
  const docs = await all<any>("SELECT kind, original_name, doc_ref, doc_date, amount, uploaded_at FROM mr_po_docs WHERE po_id=? ORDER BY id", po.id);
  const label = (k: string) => SUPPLIER_DOC_KINDS[k as keyof typeof SUPPLIER_DOC_KINDS] || "Document";

  return (
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:py-12">
      <header className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-700 text-base font-bold text-white">P</span>
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{company?.name}</div>
          <h1 className="text-xl font-semibold text-slate-900">Invoices for {po.number}</h1>
        </div>
      </header>
      <Flash sp={sp} />
      <Suspense fallback={null}><FormKeeper /><BusyFeedback /></Suspense>

      <section className="card">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="text-slate-500">Supplier</dt><dd className="font-medium text-slate-900">{po.supplier_name}</dd></div>
          <div><dt className="text-slate-500">LPO date</dt><dd className="font-medium text-slate-900">{fmtDate(po.created_at)}</dd></div>
          <div><dt className="text-slate-500">Deliver to</dt><dd className="font-medium text-slate-900">{po.site_name} ({po.store_name}){po.delivery_date ? ` by ${fmtDate(po.delivery_date)}` : ""}</dd></div>
          <div><dt className="text-slate-500">LPO total (incl. VAT)</dt><dd className="font-semibold tabular-nums text-slate-900">AED {money(t.grand)}</dd></div>
        </dl>
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer font-medium text-indigo-700">Items on the LPO ({lines.length})</summary>
          <ul className="mt-2 divide-y divide-slate-100">
            {lines.map((l: any) => <li key={l.id} className="flex justify-between gap-3 py-1.5"><span>{l.description}</span><span className="tabular-nums text-slate-600">{qtyFmt(l.qty)} {l.unit} × {money(l.unit_price)}</span></li>)}
          </ul>
        </details>
      </section>

      {docs.length > 0 && (
        <section className="card">
          <h2 className="card-title flex items-center gap-2"><FileCheck2 className="size-4 text-emerald-600" aria-hidden />Received so far</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {docs.map((d, i) => (
              <li key={i} className="flex flex-wrap gap-x-4 gap-y-1 py-2">
                <span className="font-medium text-slate-900">{label(d.kind)}</span>
                {d.doc_ref && <span>No. {d.doc_ref}</span>}
                {d.amount != null && <span className="tabular-nums">AED {money(d.amount)}</span>}
                <span className="text-slate-500">{d.original_name} · {fmtDateTime(d.uploaded_at)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <section className="card">
          <h2 className="card-title flex items-center gap-2"><FileText className="size-4 text-indigo-600" aria-hidden />Proforma invoice</h2>
          <p className="mb-3 text-sm text-slate-600">Upload it before delivery. We pay against it, then tell you to deliver.</p>
          <form action={supplierUploadAction} encType="multipart/form-data" className="space-y-3">
            <input type="hidden" name="token" value={token} /><input type="hidden" name="kind" value="proforma" />
            <div><label className="label" htmlFor="pf_file">File (PDF or photo) *</label><input id="pf_file" name="file" type="file" required accept="application/pdf,image/jpeg,image/png,image/webp" className="input" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label" htmlFor="pf_ref">Proforma no.</label><input id="pf_ref" name="doc_ref" className="input" maxLength={60} /></div>
              <div><label className="label" htmlFor="pf_amt">Amount (AED)</label><input id="pf_amt" name="amount" type="number" step="any" min="0" className="input" placeholder={money(t.grand)} /></div>
            </div>
            <div><label className="label" htmlFor="pf_notes">Note</label><input id="pf_notes" name="notes" className="input" maxLength={500} /></div>
            <button className="btn btn-primary w-full" type="submit"><Upload className="size-4" aria-hidden />Upload proforma invoice</button>
          </form>
        </section>

        <section className="card">
          <h2 className="card-title flex items-center gap-2"><Receipt className="size-4 text-indigo-600" aria-hidden />Tax invoice</h2>
          <p className="mb-3 text-sm text-slate-600">Upload it after delivery, with its number, date and amount including VAT.</p>
          <form action={supplierUploadAction} encType="multipart/form-data" className="space-y-3">
            <input type="hidden" name="token" value={token} /><input type="hidden" name="kind" value="tax_invoice" />
            <div><label className="label" htmlFor="ti_file">File (PDF or photo) *</label><input id="ti_file" name="file" type="file" required accept="application/pdf,image/jpeg,image/png,image/webp" className="input" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label" htmlFor="ti_ref">Tax invoice no. *</label><input id="ti_ref" name="doc_ref" required className="input" maxLength={60} /></div>
              <div><label className="label" htmlFor="ti_date">Invoice date</label><input id="ti_date" name="doc_date" type="date" className="input" /></div>
            </div>
            <div><label className="label" htmlFor="ti_amt">Amount incl. VAT (AED) *</label><input id="ti_amt" name="amount" type="number" step="any" min="0" required className="input" placeholder={money(t.grand)} /></div>
            <div><label className="label" htmlFor="ti_notes">Note</label><input id="ti_notes" name="notes" className="input" maxLength={500} /></div>
            <button className="btn btn-primary w-full" type="submit"><Upload className="size-4" aria-hidden />Upload tax invoice</button>
          </form>
        </section>
      </div>
      <p className="text-center text-xs text-slate-400">This page is only for {po.supplier_name}. Please do not share the link. Files: PDF, JPEG, PNG or WebP, up to 8 MB.</p>
    </main>
  );
}
