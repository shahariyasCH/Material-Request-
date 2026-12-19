import Link from "next/link";
import { redirect } from "next/navigation";
import { emailReportAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { activity, activityRange } from "@/lib/activity";
import { canReports, sites, canPage, NO_PAGE } from "@/lib/queries";
import { countBy, defaultFilter, filteredRequests, spend, supplierHistory, tiles } from "@/lib/report";
import { PO_STATUS, REQUEST_STATUS, money, qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime } from "@/lib/time";
import { Empty, Flash, PageHead, Tile } from "@/components/ui";
import PdfButton from "@/components/PdfButton";
import { PeriodFilter, Pager, rangeParams, rangeText } from "@/components/PeriodFilter";
import { Download, Mail } from "lucide-react";

function Section({ title, sub, pdf, children }: { title: string; sub?: React.ReactNode; pdf: string; children: React.ReactNode }) {
  return (
    <section className="card overflow-x-auto">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div><h2 className="card-title mb-0">{title}</h2>{sub && <div className="mt-0.5 text-sm text-slate-500">{sub}</div>}</div>
        <PdfButton href={pdf} name={title} />
      </div>
      {children}
    </section>
  );
}

/** Ranked list (the whole row opens its records): label, a thin single-hue bar for magnitude, and the value as text (values never rely on the bar). */
function BarList({ rows, fmt = String, label = (k: string) => k }: { rows: { k: string; id?: number; v: number; note?: string; href?: string }[]; fmt?: (n: number) => string; label?: (k: string) => string }) {
  const max = Math.max(...rows.map((r) => r.v), 1);
  return (
    <ul className="space-y-3">
      {rows.map((r) => {
        const body = <>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className={`min-w-0 truncate text-slate-700 ${r.href ? "group-hover:text-indigo-700 group-hover:underline" : ""}`}>{label(r.k)}{r.note && <span className="ml-1.5 text-xs text-slate-400">{r.note}</span>}</span>
            <span className="font-medium tabular-nums text-slate-900">{fmt(r.v)}</span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${Math.max(2, (r.v / max) * 100)}%` }} /></div>
        </>;
        return (
          <li key={r.id ?? r.k} title={`${label(r.k)}: ${fmt(r.v)}`}>
            {r.href ? <Link href={r.href} className="group -mx-2 -my-1 block rounded-lg px-2 py-1.5 transition-colors hover:bg-indigo-50">{body}</Link> : body}
          </li>
        );
      })}
    </ul>
  );
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "reports")) redirect(NO_PAGE);
  const sp = await searchParams;
  const d = defaultFilter();
  const f = { from: sp.from || d.from, to: sp.to || d.to, site: Number(sp.site) || undefined, status: sp.status || undefined };
  const t = tiles(ctx.cid);
  const reqs = filteredRequests(ctx.cid, f);
  const sp_ = spend(ctx.cid, f);
  const hist = supplierHistory(ctx.cid, f);
  const qs = new URLSearchParams(Object.entries({ from: f.from, to: f.to, site: sp.site || "", status: sp.status || "" }).filter(([, v]) => v)).toString();
  // Latest activity has its own period, separate from the report filter above; each keeps the other's choice.
  const pdf = (section: string) => `/api/pdf/report/${section}?${qs}`;
  const range = activityRange(sp);
  const act = activity(ctx.cid, range, Number(sp.apage));
  const reportKeep = Object.entries({ from: sp.from, to: sp.to, site: sp.site, status: sp.status }).filter((e): e is [string, string] => !!e[1]);
  const actKeep = rangeParams(range);
  // Each bar opens the list of exactly the records it counts (same dates, project and status).
  const back = new URLSearchParams([...reportKeep, ...actKeep]).toString();
  const drill = (page: string, o: Record<string, string | number | undefined>) =>
    `${page}?${new URLSearchParams(Object.entries({ report: 1, from: f.from, to: f.to, site: f.site, ...o, back }).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`;
  const siteName = new Map<string, string>(reqs.map((r) => [String(r.site_id), r.site_name]));
  const poHref = (o: Record<string, string | number | undefined>) => (canPage(ctx.who, "pos") ? drill("/pos", o) : undefined);
  const monthDates = (m: string) => {
    const [y, mo] = m.split("-").map(Number);
    const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    return { from: f.from > `${m}-01` ? f.from : `${m}-01`, to: f.to < last ? f.to : last };
  };
  const totalSpend = sp_.bySupplier.reduce((s, r) => s + r.amount, 0);

  return (
    <div className="space-y-6">
      <PageHead title="History & Reports" sub={`${fmtDate(f.from)} – ${fmtDate(f.to)}${f.site ? "" : " · all projects"}`}>
        <a href={`/api/reports/csv?${qs}`} className="btn"><Download className="size-4" aria-hidden />Export CSV</a>
        <PdfButton href={pdf("all")} name="the whole report" label="Download PDF" className="btn" />
        <form action={emailReportAction} data-confirm="Send the report now to the report recipients (Settings → Report goes to, else approvers and coordinators)?" data-confirm-title="Email report now" data-confirm-ok="Send">
          <button className="btn btn-primary" type="submit"><Mail className="size-4" aria-hidden />Email report now</button>
        </form>
      </PageHead>
      <Flash sp={sp} />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Awaiting approval" value={t.awaiting} note={`AED ${money(t.awaitingValue)} estimated`} href="/requests?status=pending_approval" warn={t.awaiting > 0} />
        <Tile label={`Open > ${t.stale} days`} value={t.staleList.length} warn={t.staleList.length > 0} />
        <Tile label="Tools overdue" value={t.overdue.length} warn={t.overdue.length > 0} />
        <Tile label="Stock running low" value={t.low.length} href="/stock" warn={t.low.length > 0} />
      </div>
      <form method="get" className="card grid grid-cols-2 gap-3 sm:grid-cols-5">
        {actKeep.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <div><label className="label" htmlFor="from">From</label><input id="from" name="from" type="date" defaultValue={f.from} className="input" /></div>
        <div><label className="label" htmlFor="to">To</label><input id="to" name="to" type="date" defaultValue={f.to} className="input" /></div>
        <div><label className="label" htmlFor="site">Project</label>
          <select id="site" name="site" defaultValue={sp.site || ""} className="input"><option value="">All</option>{sites(ctx.cid, false).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        <div><label className="label" htmlFor="status">Status</label>
          <select id="status" name="status" defaultValue={sp.status || ""} className="input"><option value="">Any</option>{Object.entries(REQUEST_STATUS).filter(([k]) => k !== "draft").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
        <div className="flex items-end gap-2"><button className="btn btn-primary" type="submit">Apply</button><Link href="/reports" className="btn">Last 90 days</Link></div>
      </form>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Section pdf={pdf("status")} title="Requests by status" sub={`${reqs.length} in range`}>
          {!reqs.length ? <Empty>No requests in this range.</Empty> : <BarList rows={countBy(reqs, (r) => r.status).map(([k, v]) => ({ k, v, href: drill("/requests", { status: k }) }))} label={(k) => REQUEST_STATUS[k] || k} />}
        </Section>
        <Section pdf={pdf("project")} title="Requests by project">
          {!reqs.length ? <Empty>No requests in this range.</Empty> : <BarList rows={countBy(reqs, (r) => String(r.site_id)).map(([k, v]) => ({ k: siteName.get(k)!, id: Number(k), v, href: drill("/requests", { site: k, status: f.status }) }))} />}
        </Section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Section pdf={pdf("stale")} title={`Requests sitting too long (open > ${t.stale} days)`}>
        {!t.staleList.length ? <p className="text-sm text-slate-500">Nothing open longer than {t.stale} days.</p> : (
          <table className="tbl tbl-stack"><thead><tr><th>Request</th><th>Project</th><th>Status</th><th>Submitted</th></tr></thead>
            <tbody>{t.staleList.map((r) => <tr key={r.id}><td><Link className="link" href={`/requests/${r.id}`}>{r.number}</Link></td><td>{r.site_name}</td><td>{REQUEST_STATUS[r.status]}</td><td>{fmtDateTime(r.submitted_at)}</td></tr>)}</tbody></table>
        )}
      </Section>
      <Section pdf={pdf("tools")} title="Overdue tools">
        {!t.overdue.length ? <p className="text-sm text-slate-500">No tools are overdue.</p> : (
          <table className="tbl tbl-stack"><thead><tr><th>Tool</th><th>Request</th><th>Who has it</th><th>Where</th><th>Due</th></tr></thead>
            <tbody>{t.overdue.map((l) => <tr key={l.id}><td>{l.description}</td><td><Link className="link" href={`/requests/${l.request_id}`}>{l.req_number}</Link></td><td>{l.requester_name}</td><td>{l.issue_location}</td><td className="font-semibold text-rose-700">{l.expected_return}</td></tr>)}</tbody></table>
        )}
      </Section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Section pdf={pdf("suppliers")} title="Spend by supplier" sub={`AED ${money(totalSpend)}`}>
          {!sp_.bySupplier.length ? <Empty>No spend.</Empty> : <BarList rows={sp_.bySupplier.map((r) => ({ k: r.k, id: r.id, v: r.amount, note: `${r.pos} PO(s)`, href: poHref({ supplier: r.id }) }))} fmt={money} />}
        </Section>
        <Section pdf={pdf("projects")} title="Spend by project">
          {!sp_.byProject.length ? <Empty>No spend.</Empty> : <BarList rows={sp_.byProject.map((r) => ({ k: r.k, id: r.id, v: r.amount, href: poHref({ site: r.id }) }))} fmt={money} />}
        </Section>
        <Section pdf={pdf("months")} title="Spend by month">
          {!sp_.byMonth.length ? <Empty>No spend.</Empty> : <BarList rows={sp_.byMonth.map((r) => ({ k: r.k, v: r.amount, href: poHref(monthDates(r.k)) }))} fmt={money} />}
        </Section>
      </div>
      <p className="text-xs text-slate-500">Spend counts POs from purchase approval onwards (not waiting, rejected or cancelled), including VAT.</p>

      <Section pdf={pdf("history")} title="Supplier history">
        {!hist.length ? <Empty>No POs in this range.</Empty> : (
          <table className="tbl tbl-stack"><thead><tr><th>Supplier</th><th>LPO</th><th>Date</th><th>Project</th><th>Status</th><th className="text-right">AED incl. VAT</th></tr></thead>
            <tbody>{hist.map((p) => <tr key={p.id}><td>{p.supplier}</td><td><Link className="link" href={`/pos/${p.id}`}>{p.number}</Link></td><td>{fmtDate(p.created_at)}</td><td>{p.site}</td><td>{PO_STATUS[p.status]}</td><td className="text-right tabular-nums">{money(p.amount)}</td></tr>)}</tbody></table>
        )}
      </Section>
      <Section pdf={pdf("low")} title="Stock running low">
        {!t.low.length ? <p className="text-sm text-slate-500">Nothing is at or below its reorder level.</p> : (
          <table className="tbl tbl-stack"><thead><tr><th>Item</th><th className="text-right">Balance</th><th className="text-right">Reorder level</th></tr></thead>
            <tbody>{t.low.map((i) => <tr key={i.id}><td>{i.name}</td><td className="text-right">{qtyFmt(i.balance)} {i.unit}</td><td className="text-right">{qtyFmt(i.reorder_level)}</td></tr>)}</tbody></table>
        )}
      </Section>
      <Section pdf={`/api/pdf/report/activity?${new URLSearchParams(actKeep)}`} title="Latest activity" sub={`${act.total} ${act.total === 1 ? "entry" : "entries"} · ${rangeText(range)}`}>
        <div className="mb-4"><PeriodFilter path="/reports" keep={reportKeep} range={range} label="Activity period" /></div>
        {!act.rows.length ? <Empty>No activity in this period.</Empty> : <table className="tbl tbl-stack"><thead><tr><th>When</th><th>Who</th><th>Record</th><th>What</th><th>Note</th></tr></thead>
          <tbody>{act.rows.map((h) => (
            <tr key={h.id}>
              <td className="whitespace-nowrap text-slate-500">{fmtDateTime(h.created_at)}</td><td>{h.user_name || "System"}</td>
              <td>{h.entity === "request" && h.entity_id ? <Link className="link" href={`/requests/${h.entity_id}`}>{h.ref}</Link> : h.entity === "po" ? <Link className="link" href={`/pos/${h.entity_id}`}>{h.ref}</Link> : h.ref}</td>
              <td>{h.action}{h.field ? ` (${h.field}: ${h.old_value ?? "—"} → ${h.new_value ?? "—"})` : ""}</td><td className="text-slate-600">{h.note}</td>
            </tr>
          ))}</tbody></table>}
        <div className="mt-4"><Pager path="/reports" keep={reportKeep} range={range} list={act} /></div>
      </Section>
    </div>
  );
}
