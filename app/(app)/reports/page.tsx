import Form from "next/form";
import Link from "next/link";
import { redirect } from "next/navigation";
import { emailReportAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { ACTIVITY_PAGE, ACTIVITY_PERIODS, activity, activityRange } from "@/lib/activity";
import { canReports, sites, canPage, NO_PAGE } from "@/lib/queries";
import { countBy, defaultFilter, filteredRequests, spend, supplierHistory, tiles } from "@/lib/report";
import { PO_STATUS, REQUEST_STATUS, money, qtyFmt } from "@/lib/shared";
import { fmtDate, fmtDateTime } from "@/lib/time";
import { Empty, Flash, PageHead, Tile } from "@/components/ui";
import { Download, Mail } from "lucide-react";

function Section({ title, sub, children }: { title: string; sub?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card overflow-x-auto">
      <div className="mb-4 flex items-baseline justify-between gap-3"><h2 className="card-title">{title}</h2>{sub && <span className="text-sm text-slate-500">{sub}</span>}</div>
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
  const range = activityRange(sp);
  const act = activity(ctx.cid, range, Number(sp.apage));
  const reportKeep = Object.entries({ from: sp.from, to: sp.to, site: sp.site, status: sp.status }).filter((e): e is [string, string] => !!e[1]);
  const actKeep = Object.entries(range.period === "all" ? {} : range.period === "dates" ? { act: "dates", afrom: range.from, ato: range.to } : { act: range.period }).filter(([, v]) => v);
  const actHref = (o: Record<string, string>) => `/reports?${new URLSearchParams([...reportKeep, ...Object.entries(o)])}`;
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
        <Section title="Requests by status" sub={`${reqs.length} in range`}>
          {!reqs.length ? <Empty>No requests in this range.</Empty> : <BarList rows={countBy(reqs, (r) => r.status).map(([k, v]) => ({ k, v, href: drill("/requests", { status: k }) }))} label={(k) => REQUEST_STATUS[k] || k} />}
        </Section>
        <Section title="Requests by project">
          {!reqs.length ? <Empty>No requests in this range.</Empty> : <BarList rows={countBy(reqs, (r) => String(r.site_id)).map(([k, v]) => ({ k: siteName.get(k)!, id: Number(k), v, href: drill("/requests", { site: k, status: f.status }) }))} />}
        </Section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Section title={`Requests sitting too long (open > ${t.stale} days)`}>
        {!t.staleList.length ? <p className="text-sm text-slate-500">Nothing open longer than {t.stale} days.</p> : (
          <table className="tbl tbl-stack"><thead><tr><th>Request</th><th>Project</th><th>Status</th><th>Submitted</th></tr></thead>
            <tbody>{t.staleList.map((r) => <tr key={r.id}><td><Link className="link" href={`/requests/${r.id}`}>{r.number}</Link></td><td>{r.site_name}</td><td>{REQUEST_STATUS[r.status]}</td><td>{fmtDateTime(r.submitted_at)}</td></tr>)}</tbody></table>
        )}
      </Section>
      <Section title="Overdue tools">
        {!t.overdue.length ? <p className="text-sm text-slate-500">No tools are overdue.</p> : (
          <table className="tbl tbl-stack"><thead><tr><th>Tool</th><th>Request</th><th>Who has it</th><th>Where</th><th>Due</th></tr></thead>
            <tbody>{t.overdue.map((l) => <tr key={l.id}><td>{l.description}</td><td><Link className="link" href={`/requests/${l.request_id}`}>{l.req_number}</Link></td><td>{l.requester_name}</td><td>{l.issue_location}</td><td className="font-semibold text-rose-700">{l.expected_return}</td></tr>)}</tbody></table>
        )}
      </Section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Section title="Spend by supplier" sub={`AED ${money(totalSpend)}`}>
          {!sp_.bySupplier.length ? <Empty>No spend.</Empty> : <BarList rows={sp_.bySupplier.map((r) => ({ k: r.k, id: r.id, v: r.amount, note: `${r.pos} PO(s)`, href: poHref({ supplier: r.id }) }))} fmt={money} />}
        </Section>
        <Section title="Spend by project">
          {!sp_.byProject.length ? <Empty>No spend.</Empty> : <BarList rows={sp_.byProject.map((r) => ({ k: r.k, id: r.id, v: r.amount, href: poHref({ site: r.id }) }))} fmt={money} />}
        </Section>
        <Section title="Spend by month">
          {!sp_.byMonth.length ? <Empty>No spend.</Empty> : <BarList rows={sp_.byMonth.map((r) => ({ k: r.k, v: r.amount, href: poHref(monthDates(r.k)) }))} fmt={money} />}
        </Section>
      </div>
      <p className="text-xs text-slate-500">Spend counts POs from purchase approval onwards (not waiting, rejected or cancelled), including VAT.</p>

      <Section title="Supplier history">
        {!hist.length ? <Empty>No POs in this range.</Empty> : (
          <table className="tbl tbl-stack"><thead><tr><th>Supplier</th><th>LPO</th><th>Date</th><th>Project</th><th>Status</th><th className="text-right">AED incl. VAT</th></tr></thead>
            <tbody>{hist.map((p) => <tr key={p.id}><td>{p.supplier}</td><td><Link className="link" href={`/pos/${p.id}`}>{p.number}</Link></td><td>{fmtDate(p.created_at)}</td><td>{p.site}</td><td>{PO_STATUS[p.status]}</td><td className="text-right tabular-nums">{money(p.amount)}</td></tr>)}</tbody></table>
        )}
      </Section>
      <Section title="Stock running low">
        {!t.low.length ? <p className="text-sm text-slate-500">Nothing is at or below its reorder level.</p> : (
          <table className="tbl tbl-stack"><thead><tr><th>Item</th><th className="text-right">Balance</th><th className="text-right">Reorder level</th></tr></thead>
            <tbody>{t.low.map((i) => <tr key={i.id}><td>{i.name}</td><td className="text-right">{qtyFmt(i.balance)} {i.unit}</td><td className="text-right">{qtyFmt(i.reorder_level)}</td></tr>)}</tbody></table>
        )}
      </Section>
      <Section title="Latest activity" sub={`${act.total} ${act.total === 1 ? "entry" : "entries"}${range.period === "all" ? " · all history" : range.from && range.from === range.to ? ` · ${fmtDate(range.from)}` : ` · ${range.from ? fmtDate(range.from) : "start"} – ${range.to ? fmtDate(range.to) : "now"}`}`}>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <nav aria-label="Activity period" className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
            {ACTIVITY_PERIODS.map((p) => (
              <Link key={p.key} scroll={false} href={actHref(p.key === "all" ? {} : { act: p.key })} aria-current={range.period === p.key ? "true" : undefined}
                className={`rounded-md px-3 py-1.5 text-sm font-medium ${range.period === p.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>{p.label}</Link>
            ))}
          </nav>
          <Form key={`${range.from}|${range.to}`} action="/reports" scroll={false} className="flex flex-wrap items-end gap-2">
            {reportKeep.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <input type="hidden" name="act" value="dates" />
            <div><label className="label" htmlFor="afrom">From date</label><input id="afrom" name="afrom" type="date" defaultValue={range.from} className="input" /></div>
            <div><label className="label" htmlFor="ato">To date</label><input id="ato" name="ato" type="date" defaultValue={range.to} className="input" /></div>
            <button className="btn" type="submit">Show dates</button>
          </Form>
        </div>
        {!act.rows.length ? <Empty>No activity in this period.</Empty> : <table className="tbl tbl-stack"><thead><tr><th>When</th><th>Who</th><th>Record</th><th>What</th><th>Note</th></tr></thead>
          <tbody>{act.rows.map((h) => (
            <tr key={h.id}>
              <td className="whitespace-nowrap text-slate-500">{fmtDateTime(h.created_at)}</td><td>{h.user_name || "System"}</td>
              <td>{h.entity === "request" && h.entity_id ? <Link className="link" href={`/requests/${h.entity_id}`}>{h.ref}</Link> : h.entity === "po" ? <Link className="link" href={`/pos/${h.entity_id}`}>{h.ref}</Link> : h.ref}</td>
              <td>{h.action}{h.field ? ` (${h.field}: ${h.old_value ?? "—"} → ${h.new_value ?? "—"})` : ""}</td><td className="text-slate-600">{h.note}</td>
            </tr>
          ))}</tbody></table>}
        {act.pages > 1 && (
          <div className="mt-4 flex items-center justify-between gap-3 text-sm text-slate-600">
            <span>{(act.page - 1) * ACTIVITY_PAGE + 1}–{(act.page - 1) * ACTIVITY_PAGE + act.rows.length} of {act.total}</span>
            <span className="flex gap-2">
              {act.page > 1 && <Link scroll={false} className="btn btn-sm" href={actHref({ ...Object.fromEntries(actKeep), apage: String(act.page - 1) })}>Newer</Link>}
              {act.page < act.pages && <Link scroll={false} className="btn btn-sm" href={actHref({ ...Object.fromEntries(actKeep), apage: String(act.page + 1) })}>Older</Link>}
            </span>
          </div>
        )}
      </Section>
    </div>
  );
}
