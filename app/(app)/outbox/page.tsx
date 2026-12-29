import Link from "next/link";
import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { one } from "@/lib/db";
import { canResend, emailEnabled, outbox } from "@/lib/mail";
import { canSettings, canPage, NO_PAGE } from "@/lib/queries";
import { fmtDateTime } from "@/lib/time";
import { Empty, Flash, PageHead } from "@/components/ui";
import { RotateCw, Send, Trash2 } from "lucide-react";
import { clearOutboxAction, resendMailAction, testEmailAction } from "@/app/actions";

export default async function OutboxPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "outbox")) redirect(NO_PAGE);
  const sp = await searchParams;
  const mails = await outbox(300);
  const open = sp.id ? await one<any>("SELECT * FROM mr_mail_log WHERE id=?", Number(sp.id)) : null;
  return (
    <div className="space-y-6">
      <PageHead title="Email Outbox" sub={await emailEnabled() ? "Every email the system sent, with its delivery status." : "Email is OFF (no SMTP settings), so nothing is sent. Every email is still saved here, and its one-click links work — open one to test."}>
        <form action={testEmailAction}><button className="btn" type="submit"><Send className="size-4" aria-hidden />Send test email to me</button></form>
        {mails.length > 0 && (ctx.who.isAdmin || canSettings(ctx.who)) && (
          <form action={clearOutboxAction} data-confirm="Remove every email from this list? This cannot be undone. Emails still on their way stay, and so does an LPO email that failed and must be sent again." data-confirm-title="Clear the Outbox" data-confirm-ok="Clear all" data-confirm-tone="danger">
            <button className="btn btn-danger-ghost" type="submit"><Trash2 className="size-4" aria-hidden />Clear all</button>
          </form>
        )}
      </PageHead>
      <Flash sp={sp} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className={`card overflow-auto p-0 lg:max-h-[75vh] ${open ? "max-lg:hidden" : ""}`}>
          {!mails.length ? <div className="p-4"><Empty>No emails yet.</Empty></div> : (
            <ul className="divide-y divide-slate-100">
              {mails.map((m) => (
                <li key={m.id}>
                  <Link href={`/outbox?id=${m.id}`} className={`block px-3 py-2 max-md:py-3 hover:bg-slate-50 ${open?.id === m.id ? "bg-indigo-50" : ""}`}>
                    <div className="truncate text-sm font-medium">{m.subject}</div>
                    <div className="flex justify-between gap-2 text-xs text-slate-500">
                      <span className="truncate">To: {m.intended_to}{m.to_addr !== m.intended_to ? ` → ${m.to_addr}` : ""}</span>
                      <span className={`whitespace-nowrap ${m.status === "failed" ? "font-medium text-rose-700" : m.status === "sent" ? "text-emerald-700" : ""}`}>{fmtDateTime(m.created_at)} · {m.status}</span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={`card min-w-0 overflow-auto ${open ? "" : "max-lg:hidden"}`}>
          {!open ? <Empty>Pick an email to read it.</Empty> : (
            <div>
              <Link href="/outbox" className="btn btn-sm mb-3 lg:hidden">← All emails</Link>
              <div className="mb-3 border-b border-slate-200 pb-2 text-sm">
                <div className="font-semibold">{open.subject}</div>
                <div className="text-slate-500">{open.from_name ? `From ${open.from_name}${open.reply_to ? ` (replies to ${open.reply_to})` : ""} · ` : ""}To {open.intended_to} · {fmtDateTime(open.created_at)} · status: {open.status}{open.error ? ` (${open.error})` : ""}</div>
                {canResend(open) && (
                  <form action={resendMailAction} className="mt-2">
                    <input type="hidden" name="id" value={open.id} />
                    <button className="btn btn-sm" type="submit"><RotateCw className="size-4" aria-hidden />Send again</button>
                  </form>
                )}
                {open.attachments && (
                  <div className="mt-1 flex flex-wrap gap-2">
                    {(JSON.parse(open.attachments) as { filename: string }[]).map((f, i) => (
                      ctx.who.isAdmin || canSettings(ctx.who)
                        ? <a key={i} className="link text-xs" href={`/api/pdf/mail/${open.id}?n=${i}&dl=1`}>📎 {f.filename}</a>
                        : <span key={i} className="text-xs text-slate-600">📎 {f.filename}</span>
                    ))}
                  </div>
                )}
              </div>
              {!open.html ? <Empty>The text of this email was cleared to save space: it was sent more than 60 days ago.</Empty> : <>
              <div className="mb-2 flex gap-2 text-xs max-md:hidden">
                <Link href={`/outbox?id=${open.id}`} className={`rounded-md px-2 py-1 ${sp.view !== "phone" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`}>Desktop</Link>
                <Link href={`/outbox?id=${open.id}&view=phone`} className={`rounded-md px-2 py-1 ${sp.view === "phone" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700"}`}>Phone</Link>
              </div>
              <iframe title="Email" srcDoc={open.html} className={`h-[65vh] rounded border border-slate-200 bg-white ${sp.view === "phone" ? "mx-auto block w-[390px] max-w-full" : "w-full"}`} sandbox="allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation" />
              </>}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
