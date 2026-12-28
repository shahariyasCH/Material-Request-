import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { receivingSites } from "@/lib/receiving";
import { borrowers, storeStock } from "@/lib/direct";
import { zonesFor } from "@/lib/forms";
import { today } from "@/lib/time";
import { Empty, Flash, PageHead } from "@/components/ui";
import DirectIssueForm from "@/components/DirectIssueForm";

export default async function NewDirectIssuePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "issue")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = await receivingSites(ctx.cid, ctx.who);
  const ids = stores.map((s) => s.id);
  const [stock, people] = await Promise.all([storeStock(ctx.cid, ids), borrowers(ctx.cid)]);
  const withZones = await Promise.all(stores.map(async (s) => ({ id: s.id, store_name: s.store_name, zones: await zonesFor(s.id) })));
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHead eyebrow={<Link href="/issue?view=direct" className="hover:text-slate-700">Issue to Site</Link>} title="Direct issue"
        sub="Give tools and equipment from the store without a request: to a site, an employee or an outside person. They are tracked until they come back." />
      <Flash sp={sp} />
      {!stores.length
        ? <section className="card"><Empty title="No store">You are not the store keeper of any store.</Empty></section>
        : <DirectIssueForm stores={withZones} stock={stock} people={people} today={today()} />}
    </div>
  );
}
