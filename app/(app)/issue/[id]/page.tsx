import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canPage, getLines, getRequest, keepsSite, NO_PAGE, requestRef } from "@/lib/queries";
import { REQUEST_TYPE } from "@/lib/shared";
import { Empty, Flash, PageHead } from "@/components/ui";
import IssueForm from "@/components/IssueForm";

export default async function IssueRequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  const { id } = await params;
  const sp = await searchParams;
  const req = await getRequest(Number(id), ctx.cid);
  if (!req) notFound();
  // The store keeper of the site (or a manager) issues; the menu page can be ticked off, the request link still works.
  if (!keepsSite(w, req.site_id)) redirect(canPage(w, "issue") ? "/issue?err=Only the store keeper of this site, or a manager, can issue." : NO_PAGE);
  const lines = (await getLines(req.id)).filter((l) => ["in_stock", "delivered"].includes(l.status));
  const open = !req.is_draft && !req.closed_at && !req.cancelled_at;

  return (
    <div className="space-y-6">
      <PageHead eyebrow={<Link href="/issue" className="hover:text-slate-700">Issue to Site</Link>}
        title={<>Issue {requestRef(req)}</>}
        sub={`${req.site_name} · ${REQUEST_TYPE[req.type]} · raised by ${req.requester_name} · from ${req.store_name}`}>
        <Link href={`/requests/${req.id}`} className="btn">Open request</Link>
      </PageHead>
      <Flash sp={sp} />
      <section className="card">
        {!open || !lines.length ? (
          <Empty title="Nothing to issue on this request">{req.closed_at ? "The request is closed." : req.cancelled_at ? "The request is cancelled." : "No line is in stock or delivered right now."}</Empty>
        ) : (
          <>
            <p className="mb-4 text-sm text-slate-600">Tick what goes out now. The ticked lines go out together on one Goods Issue Note (GIN), and the store ledger is updated straight away. After issuing, the request opens so you can print or sign the GIN.</p>
            <IssueForm cid={ctx.cid} req={req} lines={lines} />
          </>
        )}
      </section>
    </div>
  );
}
