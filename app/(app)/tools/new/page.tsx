import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { receivingSites } from "@/lib/receiving";
import { borrowers, storeStock } from "@/lib/direct";
import { zonesFor } from "@/lib/forms";
import { floorsOf } from "@/lib/floors";
import { daysFromToday, today } from "@/lib/time";
import { Empty, Flash, PageHead } from "@/components/ui";
import DirectIssueForm from "@/components/DirectIssueForm";

export default async function NewDirectIssuePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "issue")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = await receivingSites(ctx.cid, ctx.who);
  const ids = stores.map((s) => s.id);
  const [stock, people] = await Promise.all([storeStock(ctx.cid, ids), borrowers(ctx.cid)]);
  const withZones = await Promise.all(stores.map(async (s) => ({ id: s.id, store_name: s.store_name, zones: await zonesFor(s.id), floors: (await floorsOf(s.id)).map((f) => ({ id: f.id, name: f.name })) })));
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHead eyebrow={<Link href="/tools" className="hover:text-slate-700">Tools</Link>} title="Issue a tool"
        sub="Give a tool from the store to a site, an employee or an outside person. It must come back." />
      <Flash sp={sp} />
      {!stores.length
        ? <section className="card"><Empty title="No store">You are not the store keeper of any store.</Empty></section>
        : <DirectIssueForm stores={withZones} stock={stock} people={people} today={today()} days={[0, 1, 3, 7, 30].map((d) => ({ d, date: daysFromToday(d) }))} />}
    </div>
  );
}
