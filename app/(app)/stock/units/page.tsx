import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { siteUnitAction } from "@/app/actions";
import { all } from "@/lib/db";
import { canManage, canPage, isStoreKeeper, NO_PAGE } from "@/lib/queries";
import { ruleText } from "@/lib/units";
import { Empty, Flash, PageHead } from "@/components/ui";
import UnitForm from "@/components/UnitForm";

/** Stock → m³ and wheelbarrows: items the supplier brings in one unit and the site uses in another. */
export default async function UnitsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  if (!canPage(w, "stock")) redirect(NO_PAGE);
  const sp = await searchParams;
  const items = await all<any>("SELECT id, name, unit, alt_unit, alt_per FROM mr_items WHERE company_id=? AND hidden=0 AND is_tool=0 ORDER BY name", ctx.cid);
  const set = items.filter((i) => ruleText(i));
  const can = canManage(w) || isStoreKeeper(w);
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHead eyebrow={<Link href="/stock" className="hover:text-slate-700">Stock</Link>} title="m³ and wheelbarrows" sub="The supplier brings sand in m³, the site uses wheelbarrows. Set it once, and the app does the counting." />
      <Flash sp={sp} />
      {can && <UnitForm key={sp.n || ""} items={items.map((i) => ({ id: i.id, name: i.name, unit: i.unit, alt_unit: i.alt_unit || null, alt_per: i.alt_per === null ? null : Number(i.alt_per) }))} start={Number(sp.item) || 0} />}
      <section className="space-y-2" aria-labelledby="set-h">
        <h2 id="set-h" className="text-lg font-semibold text-slate-900">Already set</h2>
        {!set.length ? <div className="card"><Empty title="None yet" /></div> : (
          <ul className="space-y-2">
            {set.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-900/10">
                <span className="min-w-0"><span className="block text-[17px] font-semibold break-words text-slate-900">{i.name}</span><span className="block text-[15px] text-slate-600">{ruleText(i)}</span></span>
                {can && <span className="flex gap-2">
                  <Link href={`/stock/units?item=${i.id}&n=${i.id}`} className="btn min-h-11">Change</Link>
                  <form action={siteUnitAction} data-confirm={`Count “${i.name}” in ${i.unit} only? The stock stays the same.`} data-confirm-title="Remove the second unit" data-confirm-ok="Remove">
                    <input type="hidden" name="id" value={i.id} /><button type="submit" className="btn min-h-11">Remove</button>
                  </form>
                </span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
