import Link from "next/link";
import { emailRequestDecisionAction } from "@/app/actions";
import { one } from "@/lib/db";
import { checkLink } from "@/lib/mail";
import { getLines, getRequest, userById } from "@/lib/queries";
import { money, qtyFmt } from "@/lib/shared";
import { fmtDateTime } from "@/lib/time";
import { Flash } from "@/components/ui";
import EmailShell from "@/components/EmailShell";

/** Landing page of a one-click request link (mr_email_action). The link acts as that approver; every rule still applies. */
export default async function EmailRequestPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  if (sp.done) {
    return <EmailShell title={sp.err ? "Not done" : "Done"}><Flash sp={sp} /></EmailShell>;
  }
  const c = await checkLink(sp.t || "", "request");
  if (!c.ok) return <EmailShell title="This link cannot be used"><p className="text-sm text-slate-700">{c.reason}</p></EmailShell>;
  const rid = c.row.entity_id;
  const cid = (await one<any>("SELECT company_id FROM mr_requests WHERE id=?", rid))?.company_id;
  const req = cid ? await getRequest(rid, cid) : null;
  if (!req) return <EmailShell title="This link cannot be used"><p className="text-sm">This request no longer exists.</p></EmailShell>;
  const me = await userById(c.row.user_id);
  const pending = (await getLines(rid)).filter((l) => l.status === "pending_approval");
  const reject = sp.a === "reject";
  return (
    <EmailShell title={`${reject ? "Reject" : "Approve"} ${req.number}`}>
      <p className="mb-3 text-sm text-slate-600">{req.site_name} · raised by {req.requester_name} · required by {fmtDateTime(req.required_by)}. Acting as <b>{me?.name}</b>.</p>
      {!pending.length ? <p className="text-sm">Nothing on this request is waiting for approval any more.</p> : (
        <>
          <table className="tbl mb-4">
            <thead><tr><th>#</th><th>Item</th><th>Qty</th><th className="text-right">Est. AED</th></tr></thead>
            <tbody>{pending.map((l) => <tr key={l.id}><td>{l.line_no}</td><td>{l.description}<div className="text-xs text-slate-500">{[l.location_of_use, l.purpose].filter(Boolean).join(" · ")}</div></td><td>{qtyFmt(l.qty)} {l.unit}</td><td className="text-right">{money(l.qty * l.est_price)}</td></tr>)}</tbody>
          </table>
          <form action={emailRequestDecisionAction} className="space-y-3">
            <input type="hidden" name="t" value={sp.t} /><input type="hidden" name="a" value={reject ? "reject" : "approve"} />
            {reject && <div><label className="label" htmlFor="reason">Reason for rejecting (required)</label><textarea id="reason" name="reason" className="input" rows={3} required /></div>}
            <div className="flex flex-wrap gap-2">
              <button className={`btn ${reject ? "btn-danger" : "btn-success"}`} type="submit">{reject ? `Reject ${pending.length} line(s)` : `Approve ${pending.length} line(s) in full`}</button>
              <Link className="btn" href={`/email/request?t=${encodeURIComponent(sp.t)}&a=${reject ? "approve" : "reject"}`}>{reject ? "Approve instead" : "Reject instead"}</Link>
              <Link className="btn" href={`/requests/${rid}`}>Approve less in the app</Link>
            </div>
          </form>
        </>
      )}
    </EmailShell>
  );
}
