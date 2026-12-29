import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { receivingSites } from "@/lib/receiving";
import { storeStock } from "@/lib/direct";
import { Empty, Flash, PageHead } from "@/components/ui";
import ComplaintForm from "@/components/ComplaintForm";

/** A tool in the store does not work: which one, what is wrong, a photo. */
export default async function NewComplaintPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "issue")) redirect(NO_PAGE);
  const sp = await searchParams;
  const stores = await receivingSites(ctx.cid, ctx.who);
  const stock = await storeStock(ctx.cid, stores.map((s) => s.id));
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <PageHead eyebrow={<Link href="/tools?view=complaints" className="hover:text-slate-700">Tools</Link>} title="New complaint" sub="A tool in the store is damaged or does not work. It leaves the stock until it is fixed." />
      <Flash sp={sp} />
      {!stores.length
        ? <section className="card"><Empty title="No store">You are not the store keeper of any store.</Empty></section>
        : <ComplaintForm stores={stores.map((s) => ({ id: s.id, store_name: s.store_name }))} stock={stock} />}
      <p className="px-1 text-[15px] text-slate-600">Is the tool still with someone? <Link className="link" href="/tools">Return it</Link> and choose Damaged.</p>
    </div>
  );
}
