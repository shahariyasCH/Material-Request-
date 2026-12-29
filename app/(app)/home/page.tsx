import Link from "next/link";
import { ChevronRight, Plus } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { buildNav } from "@/lib/nav";
import { canRaise } from "@/lib/queries";
import { ICONS } from "@/components/icons";
import { AlertBar, BottomAction, PageHead } from "@/components/ui";
import { NotifyBanner } from "@/components/NotifyButton";
import { InstallBanner } from "@/components/InstallApp";

export const metadata = { title: "Home" };

/** The first screen: what is waiting, then one big card per place the person works in. */
export default async function HomePage() {
  const ctx = await requireCtx();
  const nav = await buildNav(ctx);
  const waiting = nav.filter((n) => n.count && n.waiting);
  const total = waiting.reduce((t, n) => t + (n.count || 0), 0);
  const top = [...waiting].sort((a, b) => (b.count || 0) - (a.count || 0))[0];
  const raise = canRaise(ctx.who);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHead title="Home" sub={ctx.company.name}>
        {raise && <Link href="/requests/new" className="btn btn-primary max-lg:hidden"><Plus className="size-4" aria-hidden />New request</Link>}
      </PageHead>
      {total > 0 && top && (
        <AlertBar href={top.href}>
          {waiting.length === 1 ? `${total} ${top.waiting}` : `${total} things waiting for you`}
        </AlertBar>
      )}
      <div className="mb-4 space-y-3"><InstallBanner /><NotifyBanner /></div>
      <h2 className="mt-2 mb-3 font-display text-[22px] font-semibold text-slate-900">What are you working on?</h2>
      <ul className="space-y-3">
        {nav.map((n) => {
          const Icon = ICONS[n.icon];
          const line = n.count && n.waiting ? `${n.count} ${n.waiting}` : n.about;
          return (
            <li key={n.href}>
              <Link href={n.href} className="card flex min-h-20 items-center gap-4 p-4 transition hover:shadow-md active:scale-[.99]">
                <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-indigo-100 text-indigo-700"><Icon className="size-7" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-display text-[20px] leading-tight font-semibold text-slate-900">{n.label}</span>
                  <span className={`mt-0.5 block truncate text-[15px] ${n.count && n.waiting ? "font-semibold text-indigo-700" : "text-slate-500"}`}>{line}</span>
                </span>
                <ChevronRight className="size-6 shrink-0 text-slate-400" aria-hidden />
              </Link>
            </li>
          );
        })}
      </ul>
      {raise && <BottomAction href="/requests/new"><Plus className="size-5" aria-hidden />New request</BottomAction>}
    </div>
  );
}
