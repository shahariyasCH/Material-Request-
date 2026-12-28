import Link from "next/link";

// Report charts (History & Reports). One hue (indigo) for magnitude: every chart here has a single series, so no legend.
// Values are always printed as text; the bar only shows size. Hover or keyboard focus shows the full readout.

type Row = { k: string; id?: number; v: number; note?: string; href?: string };

/** The card's headline number, with what it counts. */
export function Hero({ value, label }: { value: string; label: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="whitespace-nowrap text-2xl font-semibold tracking-tight text-slate-900 xl:text-[28px]">{value}</span>
      <span className="whitespace-nowrap text-sm text-slate-500">{label}</span>
    </div>
  );
}

const pct = (v: number, total: number) => (total > 0 ? Math.round((v / total) * 100) : 0);

/** Ranked bars: label and value on one line, a thin bar under it (square at the start, 4px rounded end), share of the total. */
export function RankBars({ rows, fmt = String, label = (k: string) => k }: { rows: Row[]; fmt?: (n: number) => string; label?: (k: string) => string }) {
  const max = Math.max(...rows.map((r) => r.v), 0) || 1;
  const total = rows.reduce((s, r) => s + r.v, 0);
  return (
    <ul className="space-y-2">
      {rows.map((r) => {
        const share = pct(r.v, total);
        const body = (
          <>
            <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
              <span className={`min-w-0 truncate text-slate-700 ${r.href ? "group-hover:text-indigo-700" : ""}`}>
                {label(r.k)}{r.note && <span className="ml-1.5 text-xs text-slate-400">{r.note}</span>}
              </span>
              <span className="flex shrink-0 items-baseline gap-2">
                <span className="font-semibold tabular-nums text-slate-900">{fmt(r.v)}</span>
                <span className="w-10 text-right text-xs tabular-nums text-slate-500">{share}%</span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-indigo-50">
              <div className="h-2 rounded-r-[4px] bg-indigo-500 transition-[width] duration-500 group-hover:bg-indigo-600" style={{ width: `${Math.max(1.5, (r.v / max) * 100)}%` }} />
            </div>
          </>
        );
        const name = `${label(r.k)}: ${fmt(r.v)} (${share}% of the total)`;
        return (
          <li key={r.id ?? r.k}>
            {r.href
              ? <Link href={r.href} title={name} className="group -mx-2 block rounded-lg px-2 py-2 transition-colors hover:bg-slate-50 focus-visible:bg-slate-50">{body}<span className="sr-only"> ({share}% of the total). Open the list</span></Link>
              : <div title={name} className="-mx-2 px-2 py-2">{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (k: string, long = false) => {
  const [y, m] = k.split("-").map(Number);
  return `${MONTHS[m - 1] ?? k}${long ? ` ${y}` : ""}`;
};

/** "YYYY-MM" keys from the month of from to the month of to (at most 24). */
function monthsBetween(from?: string, to?: string): string[] {
  if (!from || !to) return [];
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number);
  const end = to.slice(0, 7);
  while (out.length < 24) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    if (k > end) break;
    out.push(k);
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** Columns over time (oldest left): one column a month, grown from the baseline, value on hover and on the latest month. */
export function MonthColumns({ rows, fmt = String, from, to, href }: { rows: Row[]; fmt?: (n: number) => string; from?: string; to?: string; href?: (month: string) => string | undefined }) {
  // Every month of the chosen dates, so a month with no spend shows as empty instead of disappearing.
  const have = new Map(rows.map((r) => [r.k, r]));
  const keys = [...new Set([...rows.map((r) => r.k), ...monthsBetween(from, to)])].sort();
  const list: Row[] = keys.map((k) => have.get(k) ?? { k, v: 0, href: href?.(k) });
  const max = Math.max(...list.map((r) => r.v), 0) || 1;
  const H = 150;
  return (
    <figure className="m-0">
      <div className="relative" style={{ height: H + 28 + 30 }}>
        {/* Recessive guides at half and full scale */}
        {[1, 0.5].map((g) => (
          <div key={g} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-200" style={{ bottom: 28 + g * H }}>
            <span className="absolute -top-2.5 left-0 bg-white pr-1 text-[10px] tabular-nums text-slate-400">{fmt(max * g)}</span>
          </div>
        ))}
        <div className="absolute inset-x-0 bottom-7 border-t border-slate-300" />
        <ol className="absolute inset-x-0 bottom-0 top-0 flex items-end justify-around gap-1.5 pl-12">
          {list.map((r, i) => {
            const h = r.v > 0 ? Math.max(3, (r.v / max) * H) : 0;
            const last = i === list.length - 1;
            // Keep the hover label inside the card: anchored left at the start, right at the end, centred between.
            const tipAt = list.length > 2 && i < list.length / 3 ? "left-0" : list.length > 2 && i >= (2 * list.length) / 3 ? "right-0" : list.length <= 2 && last && list.length > 1 ? "right-0" : "left-1/2 -translate-x-1/2";
            const name = `${monthName(r.k, true)}: ${fmt(r.v)}`;
            const col = (
              <>
                <span className={`absolute ${tipAt} z-10 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow-sm transition-opacity opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100`} style={{ bottom: h + 34 }}>
                  <b className="font-semibold">{fmt(r.v)}</b> <span className="text-slate-300">{monthName(r.k, true)}</span>
                </span>
                {last && <span className="absolute left-1/2 -translate-x-1/2 text-xs font-semibold tabular-nums text-slate-900 group-hover:opacity-0" style={{ bottom: h + 32 }}>{fmt(r.v)}</span>}
                <span className="block w-full max-w-10 rounded-t-[4px] bg-indigo-500 transition-colors group-hover:bg-indigo-600" style={{ height: h }} />
                <span className="mt-2 block h-5 text-[11px] leading-5 text-slate-500">{monthName(r.k, i === 0 || r.k.endsWith("-01"))}</span>
              </>
            );
            const cls = "group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end outline-none";
            return (
              <li key={r.k} className="flex h-full min-w-0 flex-1">
                {r.href
                  ? <Link href={r.href} className={cls}>{col}<span className="sr-only">. Open the list</span></Link>
                  : <div tabIndex={0} aria-label={name} className={cls}>{col}</div>}
              </li>
            );
          })}
        </ol>
      </div>
      {/* The same numbers as text, for screen readers and for reading exact values. */}
      <table className="sr-only"><caption>Spend by month</caption><thead><tr><th>Month</th><th>Amount</th></tr></thead>
        <tbody>{list.map((r) => <tr key={r.k}><td>{monthName(r.k, true)}</td><td>{fmt(r.v)}</td></tr>)}</tbody></table>
    </figure>
  );
}
