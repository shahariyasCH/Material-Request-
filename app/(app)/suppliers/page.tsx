import { redirect } from "next/navigation";
import { saveSupplierAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { canSeeBank, canSettings, poCanEdit, canPage, NO_PAGE } from "@/lib/queries";
import { supplierList } from "@/lib/suppliers";
import { Flash, PageHead, Tile } from "@/components/ui";
import { SuppliersTable, type SupRow } from "@/components/tables";
import SupplierFields from "@/components/SupplierFields";

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "suppliers")) redirect(NO_PAGE);
  const sp = await searchParams;
  const list = await supplierList(ctx.cid);
  const rows: SupRow[] = list.map((s) => ({
    id: s.id, name: s.name, contact: [s.contact_person, s.phone].filter(Boolean).join(" · "), categories: s.categories || "",
    pos: s.pos, spend: Math.round(s.spend * 100) / 100, last_quote: s.last_quote || "", last_delivery: s.last_delivery || "", active: !!s.active,
  }));
  const active = rows.filter((r) => r.active).length;
  const spend = rows.reduce((a, r) => a + r.spend, 0);
  const canEdit = poCanEdit(w) || canSettings(w);
  return (
    <div className="space-y-6">
      <PageHead title="Suppliers" sub="Each supplier's record builds up with every PO: price history, last quote, last delivery." />
      <Flash sp={sp} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Active suppliers" value={active} />
        <Tile label="With a PO" value={rows.filter((r) => r.pos > 0).length} />
        <Tile label="Spend (approved POs)" value={`AED ${spend.toLocaleString("en-US", { maximumFractionDigits: 0 })}`} note="Including VAT" />
        <Tile label="Inactive" value={rows.length - active} />
      </div>
      <SuppliersTable rows={rows} />
      {canEdit && (
        <section className="card">
          <h2 className="card-title">Add supplier</h2>
          <form action={saveSupplierAction} className="space-y-4">
            <SupplierFields bank={canSeeBank(w)} />
            <div className="flex justify-end"><button className="btn btn-primary" type="submit">Add supplier</button></div>
          </form>
        </section>
      )}
    </div>
  );
}
