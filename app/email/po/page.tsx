import Link from "next/link";
import { emailPoDecisionAction } from "@/app/actions";
import { one } from "@/lib/db";
import { lpoHtml } from "@/lib/lpo";
import { checkLink } from "@/lib/mail";
import { getPo, userById } from "@/lib/queries";
import { Flash } from "@/components/ui";
import EmailShell from "@/components/EmailShell";

/** Landing page of a one-click purchase link (mr_po_email_action). */
export default async function EmailPoPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  if (sp.done) return <EmailShell title={sp.err ? "Not done" : "Done"}><Flash sp={sp} /></EmailShell>;
  const c = await checkLink(sp.t || "", "po");
  if (!c.ok) return <EmailShell title="This link cannot be used"><p className="text-sm text-slate-700">{c.reason}</p></EmailShell>;
  const cid = (await one<any>("SELECT company_id FROM mr_pos WHERE id=?", c.row.entity_id))?.company_id;
  const po = cid ? await getPo(c.row.entity_id, cid) : null;
  if (!po) return <EmailShell title="This link cannot be used"><p className="text-sm">This PO no longer exists.</p></EmailShell>;
  const me = await userById(c.row.user_id);
  const reject = sp.a === "reject";
  return (
    <EmailShell title={`${reject ? "Reject" : "Approve"} purchase ${po.number}`}>
      <p className="mb-3 text-sm text-slate-600">{po.supplier_name} → {po.site_name}. Acting as <b>{me?.name}</b>.</p>
      {po.status !== "pending_approval" ? <p className="text-sm">This PO is no longer waiting for purchase approval.</p> : (
        <form action={emailPoDecisionAction} className="mb-4 space-y-3">
          <input type="hidden" name="t" value={sp.t} /><input type="hidden" name="a" value={reject ? "reject" : "approve"} />
          {reject && <div><label className="label" htmlFor="reason">Reason (required)</label><textarea id="reason" name="reason" className="input" rows={3} required /></div>}
          <div className="flex flex-wrap gap-2">
            <button className={`btn ${reject ? "btn-danger" : "btn-success"}`} type="submit">{reject ? "Reject purchase" : "Approve purchase"}</button>
            <Link className="btn" href={`/email/po?t=${encodeURIComponent(sp.t)}&a=${reject ? "approve" : "reject"}`}>{reject ? "Approve instead" : "Reject instead"}</Link>
            <Link className="btn" href={`/pos/${po.id}/edit`}>Edit PO in the app</Link>
          </div>
        </form>
      )}
      <div className="overflow-x-auto rounded border border-slate-200 p-3" dangerouslySetInnerHTML={{ __html: await lpoHtml(po.id, cid) }} />
    </EmailShell>
  );
}
