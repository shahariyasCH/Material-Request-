// Today / This week / This month / All / chosen dates, for a "Latest …" list, with Newer/Older paging.
// `keep` is what else is in the page's address (other filters, the open tab) and must survive a click.
import Form from "next/form";
import Link from "next/link";
import { ACTIVITY_PAGE, ACTIVITY_PERIODS, type ActivityRange } from "@/lib/activity";
import { fmtDate } from "@/lib/time";

type Pairs = [string, string][];
const href = (path: string, pairs: Pairs) => (pairs.length ? `${path}?${new URLSearchParams(pairs)}` : path);

/** The address parts that stand for this range ("all" needs none). */
export function rangeParams(r: ActivityRange): Pairs {
  if (r.period === "all") return [];
  const p: Pairs = r.period === "dates" ? [["act", "dates"], ["afrom", r.from], ["ato", r.to]] : [["act", r.period]];
  return p.filter(([, v]) => v);
}

export function rangeText(r: ActivityRange) {
  if (r.period === "all") return "all history";
  if (r.from && r.from === r.to) return fmtDate(r.from);
  return `${r.from ? fmtDate(r.from) : "start"} – ${r.to ? fmtDate(r.to) : "now"}`;
}

export function PeriodFilter({ path, keep, range, label }: { path: string; keep: Pairs; range: ActivityRange; label: string }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <nav aria-label={label} className="flex flex-wrap gap-1 max-sm:w-full max-sm:justify-between rounded-lg bg-slate-100 p-1">
        {ACTIVITY_PERIODS.map((p) => (
          <Link key={p.key} scroll={false} href={href(path, p.key === "all" ? keep : [...keep, ["act", p.key]])} aria-current={range.period === p.key ? "true" : undefined}
            className={`rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap max-sm:px-2 max-sm:text-[13px] ${range.period === p.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>{p.label}</Link>
        ))}
      </nav>
      <Form key={`${range.from}|${range.to}`} action={path} scroll={false} className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap max-sm:w-full max-sm:[&_.btn]:col-span-2">
        {keep.map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="act" value="dates" />
        <div><label className="label" htmlFor="afrom">From date</label><input id="afrom" name="afrom" type="date" defaultValue={range.from} className="input" /></div>
        <div><label className="label" htmlFor="ato">To date</label><input id="ato" name="ato" type="date" defaultValue={range.to} className="input" /></div>
        <button className="btn" type="submit">Show dates</button>
      </Form>
    </div>
  );
}

export function Pager({ path, keep, range, list }: { path: string; keep: Pairs; range: ActivityRange; list: { rows: unknown[]; total: number; page: number; pages: number } }) {
  if (list.pages < 2) return null;
  const to = (page: number) => href(path, [...keep, ...rangeParams(range), ["apage", String(page)]]);
  const first = (list.page - 1) * ACTIVITY_PAGE;
  return (
    <div className="flex items-center justify-between gap-3 text-sm text-slate-600">
      <span>{first + 1}–{first + list.rows.length} of {list.total}</span>
      <span className="flex gap-2">
        {list.page > 1 && <Link scroll={false} className="btn btn-sm" href={to(list.page - 1)}>Newer</Link>}
        {list.page < list.pages && <Link scroll={false} className="btn btn-sm" href={to(list.page + 1)}>Older</Link>}
      </span>
    </div>
  );
}
