import Link from "next/link";
import { AlertCircle, Check, CheckCircle2, ChevronRight, Inbox } from "lucide-react";
import { LINE_STATUS, PO_STATUS, REQUEST_STATUS } from "@/lib/shared";
import { fmtDateTime } from "@/lib/time";

/** Status colour families. Each pill also carries a text label, so colour is never the only signal. */
const TONES = {
  amber: "bg-amber-50 text-amber-800 ring-amber-600/20 [--dot:var(--color-amber-500)]",
  sky: "bg-sky-50 text-sky-800 ring-sky-600/20 [--dot:var(--color-sky-500)]",
  indigo: "bg-indigo-50 text-indigo-700 ring-indigo-600/20 [--dot:var(--color-indigo-500)]",
  violet: "bg-violet-50 text-violet-700 ring-violet-600/20 [--dot:var(--color-violet-500)]",
  emerald: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 [--dot:var(--color-emerald-500)]",
  rose: "bg-rose-50 text-rose-700 ring-rose-600/20 [--dot:var(--color-rose-500)]",
  slate: "bg-slate-100 text-slate-700 ring-slate-500/20 [--dot:var(--color-slate-400)]",
} as const;

export function toneOf(status: string): keyof typeof TONES {
  if (["rejected", "cancelled"].includes(status)) return "rose";
  if (["closed", "issued", "returned", "kept_in_store", "fully_delivered", "ready_to_close", "approved"].includes(status)) return "emerald";
  if (["pending_approval"].includes(status)) return "amber";
  if (["draft"].includes(status)) return "slate";
  if (["tools_out"].includes(status)) return "violet";
  if (["to_buy", "po_raised", "sent", "confirmed", "partially_delivered"].includes(status)) return "indigo";
  return "sky";
}

export function Badge({ status, kind = "request" }: { status: string; kind?: "request" | "line" | "po" }) {
  const label = (kind === "po" ? PO_STATUS : kind === "line" ? LINE_STATUS : REQUEST_STATUS)[status] || status;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset max-md:whitespace-normal ${TONES[toneOf(status)]}`}>
      <span className="size-1.5 rounded-full bg-[var(--dot)]" aria-hidden />
      {label}
    </span>
  );
}

export function Flash({ sp }: { sp: { ok?: string; err?: string } }) {
  if (!sp.ok && !sp.err) return null;
  const err = !!sp.err;
  const Icon = err ? AlertCircle : CheckCircle2;
  return (
    <div role={err ? "alert" : "status"}
      className={`mb-5 flex items-start gap-3 rounded-xl px-4 py-3 text-sm ring-1 ring-inset ${err ? "bg-rose-50 text-rose-800 ring-rose-600/15" : "bg-emerald-50 text-emerald-800 ring-emerald-600/15"}`}>
      <Icon className={`mt-0.5 size-[18px] shrink-0 ${err ? "text-rose-500" : "text-emerald-500"}`} aria-hidden />
      <span>{sp.err || sp.ok}</span>
    </div>
  );
}

export function PageHead({ title, sub, eyebrow, children }: { title: React.ReactNode; sub?: React.ReactNode; eyebrow?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-4 sm:mb-6">
      <div className="min-w-0">
        {eyebrow && <div className="mb-1 text-[13px] font-medium text-slate-500">{eyebrow}</div>}
        {/* On a phone the title is shown in the top bar (components/AppShell.tsx), so here it is for screen readers only. */}
        <h1 className="page-title font-display text-[28px] leading-tight font-semibold tracking-tight text-slate-900 sm:text-[32px]">{title}</h1>
        {sub && <div className={`mt-1 text-sm text-slate-500 ${typeof sub === "string" ? "max-lg:hidden" : ""}`}>{sub}</div>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>*]:min-w-[calc(50%-0.25rem)] max-sm:[&>*]:flex-1 max-sm:[&_.btn]:w-full">{children}</div>}
    </div>
  );
}

/** Stat tile: label (sentence case), value (semibold, tabular), optional note. Warn adds an icon + text cue, not colour alone. */
/** The dark banner for what is waiting, e.g. "12 requests waiting". The whole bar opens it. */
export function AlertBar({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="mb-4 flex min-h-14 items-center gap-3 rounded-2xl bg-indigo-700 px-4 py-3 text-white shadow-card transition hover:bg-indigo-800">
      <AlertCircle className="size-6 shrink-0" aria-hidden />
      <span className="flex-1 text-[15px] font-semibold">{children}</span>
      <ChevronRight className="size-5 shrink-0 opacity-80" aria-hidden />
    </Link>
  );
}

/** Pill tabs: Today / Late / Next / Done style. Each is a link; the current one is filled. */
export function Segments({ items, label }: { items: { href: string; label: string; active: boolean; count?: number }[]; label: string }) {
  return (
    <nav aria-label={label} className="mr-scroll mb-4 flex gap-1 overflow-x-auto rounded-2xl bg-white/70 p-1 ring-1 ring-slate-900/5">
      {items.map((t) => (
        <Link key={t.href} href={t.href} aria-current={t.active ? "page" : undefined}
          className={`flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-[15px] font-medium whitespace-nowrap transition ${t.active ? "bg-sand-300 text-sand-ink shadow-xs" : "text-slate-600 hover:text-slate-900"}`}>
          {t.label}{t.count ? <span className={`rounded-full px-1.5 text-xs font-semibold ${t.active ? "bg-white/60" : "bg-slate-100"}`}>{t.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

/** The one big action of a screen ("New request"). On a phone it sits at the bottom, in thumb reach. */
export function BottomAction({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <div className="bottom-action no-print max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-20 max-lg:bg-gradient-to-t max-lg:from-[var(--page-bg)] max-lg:via-[var(--page-bg)] max-lg:to-transparent max-lg:px-4 max-lg:pt-6 max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] lg:hidden">
      <Link href={href} className="flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-sand-300 text-[17px] font-semibold text-sand-ink shadow-card transition hover:bg-sand-400">{children}</Link>
    </div>
  );
}

/** A friendly empty screen: an icon, one line in bold and one hint. */
export function EmptyState({ icon: Icon = Inbox, title, children }: { icon?: React.ComponentType<{ className?: string }>; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <Icon className="mb-3 size-12 text-slate-400" aria-hidden />
      <p className="text-lg font-semibold text-slate-800">{title}</p>
      {children ? <p className="mt-1 text-[15px] text-slate-500">{children}</p> : null}
    </div>
  );
}

export function Tile({ label, value, href, warn, note }: { label: string; value: React.ReactNode; href?: string; warn?: boolean; note?: string }) {
  const inner = (
    <div className="card h-full p-4 transition-shadow max-sm:p-3.5 hover:shadow-md">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <div className="text-[13px] font-medium text-slate-500">{label}</div>
        {warn && <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700"><AlertCircle className="size-3.5" aria-hidden />Needs attention</span>}
      </div>
      <div className="mt-2 text-[28px] leading-none max-sm:text-[22px] font-semibold tracking-tight text-slate-900 tabular-nums">{value}</div>
      {note && <div className="mt-2 text-xs text-slate-500 max-sm:mt-1.5">{note}</div>}
    </div>
  );
  return href ? <Link href={href} className="block rounded-xl focus-visible:outline-2 focus-visible:outline-indigo-600">{inner}</Link> : inner;
}

export function Empty({ children, title, icon: Icon = Inbox }: { children?: React.ReactNode; title?: string; icon?: React.ComponentType<{ className?: string }> }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 px-6 py-10 text-center">
      <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-slate-100"><Icon className="size-5 text-slate-400" /></div>
      {title && <div className="text-sm font-semibold text-slate-900">{title}</div>}
      {children && <div className="mt-1 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function Dl({ items, cols = 3 }: { items: [string, React.ReactNode][]; cols?: 1 | 2 | 3 }) {
  const grid = cols === 1 ? "grid-cols-1" : cols === 2 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3";
  return (
    <dl className={`grid gap-x-6 gap-y-4 text-sm ${grid}`}>
      {items.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => (
        <div key={k} className="min-w-0"><dt className="text-xs font-medium text-slate-500">{k}</dt><dd className="mt-0.5 break-words text-slate-900">{v}</dd></div>
      ))}
    </dl>
  );
}

function initials(name?: string) {
  return (name || "System").split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

/** History as an activity feed: who did what, when, with old → new values for changes. */
export function HistoryTable({ rows }: { rows: any[] }) {
  if (!rows.length) return <Empty title="No history yet" />;
  return (
    <ol className="relative">
      {rows.map((h, i) => (
        <li key={h.id} className="relative flex gap-3 pb-5 last:pb-0">
          {i < rows.length - 1 && <span className="absolute top-8 bottom-0 left-[13px] w-px bg-slate-200" aria-hidden />}
          <span className="relative flex size-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600 ring-4 ring-white">{initials(h.user_name)}</span>
          <div className="min-w-0 flex-1 pt-0.5 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <div className="text-slate-700"><span className="font-semibold text-slate-900">{h.user_name || "System"}</span> · {h.action}</div>
              <time className="text-xs whitespace-nowrap text-slate-400" dateTime={h.created_at}>{fmtDateTime(h.created_at)}</time>
            </div>
            {h.field && (
              <div className="mt-1 text-[13px] text-slate-600"><code className="rounded bg-slate-100 px-1 text-xs">{h.field}</code> <s className="text-slate-400">{h.old_value || "—"}</s> → <span className="font-medium text-slate-900">{h.new_value || "—"}</span></div>
            )}
            {h.note && <div className="mt-0.5 text-[13px] text-slate-500">{h.note}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Vertical progress stepper: done steps get a check, the first open step is "current". */
export function Stepper({ steps }: { steps: { label: string; done: boolean; note?: React.ReactNode; skip?: boolean }[] }) {
  const shown = steps.filter((s) => !s.skip);
  const current = shown.findIndex((s) => !s.done);
  return (
    <ol className="space-y-0" aria-label="Progress">
      {shown.map((s, i) => {
        const state = s.done ? "done" : i === current ? "current" : "todo";
        return (
          <li key={s.label} className="relative flex gap-3 pb-4 last:pb-0" aria-current={state === "current" ? "step" : undefined}>
            {i < shown.length - 1 && <span aria-hidden className={`absolute left-[11px] top-6 h-[calc(100%-20px)] w-px ${s.done ? "bg-indigo-300" : "bg-slate-200"}`} />}
            <span aria-hidden className={`relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
              state === "done" ? "bg-indigo-600 text-white" : state === "current" ? "bg-white text-indigo-700 ring-2 ring-indigo-600" : "bg-white text-slate-400 ring-1 ring-slate-300"}`}>
              {state === "done" ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <div className="min-w-0 pt-0.5">
              <div className={`text-sm ${state === "todo" ? "text-slate-500" : "font-medium text-slate-900"}`}>{s.label}<span className="sr-only"> ({state === "done" ? "done" : state === "current" ? "current step" : "to do"})</span></div>
              {s.note && <div className="text-xs text-slate-500">{s.note}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Shown above a list opened from a History & Reports bar: what it is limited to, and the ways out. */
export function ReportScope({ parts, back, all }: { parts: string[]; back?: string; all: string }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-indigo-50 px-4 py-3 text-sm ring-1 ring-indigo-200">
      <span className="mr-auto text-slate-700">From the report: <b className="font-medium text-slate-900">{parts.filter(Boolean).join(" · ")}</b></span>
      <Link className="link py-2" href={`/reports${back ? `?${back}` : ""}`}>← Back to report</Link>
      <Link className="link py-2" href={all}>Clear filter</Link>
    </div>
  );
}
