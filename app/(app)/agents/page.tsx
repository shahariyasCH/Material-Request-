import { redirect } from "next/navigation";
import Link from "next/link";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { AGENTS, agentOn } from "@/lib/agents";
import { aiReady, geminiStatus } from "@/lib/ai";
import { accountsOnly, canPage } from "@/lib/queries";
import { fmtDateTime } from "@/lib/time";
import { AGENT_NAME } from "@/lib/shared";
import { PageHead } from "@/components/ui";
import AskAi from "@/components/AskAi";

export default async function AgentsPage() {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "ai")) redirect(accountsOnly(ctx.who) ? "/accounts" : "/requests");
  const status = await geminiStatus();
  const since = new Date(Date.now() - 7 * 86400e3).toISOString().slice(0, 10);
  const counts = await all<any>("SELECT agent, COUNT(*) n FROM mr_history WHERE company_id=? AND agent IS NOT NULL AND created_at >= ? GROUP BY agent", ctx.cid, since);
  const recent = await all<any>("SELECT created_at, agent, ref, action, note FROM mr_history WHERE company_id=? AND agent IS NOT NULL ORDER BY id DESC LIMIT 8", ctx.cid);
  const countOf = (name: string) => Number(counts.find((c) => c.agent === name)?.n || 0);
  const cards = await Promise.all(AGENTS.map(async (a) => ({ ...a, on: a.setting ? await agentOn(ctx.cid, a.key) : true, n: countOf(a.name) })));
  const tone = status.state === "ok" ? "bg-emerald-50 text-emerald-900 ring-emerald-200" : status.state === "off" ? "bg-slate-50 text-slate-700 ring-slate-200" : "bg-rose-50 text-rose-900 ring-rose-200";

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <PageHead title={AGENT_NAME} sub="Ask anything about requests, stock, LPOs, suppliers and payments." />

      <AskAi ready={aiReady()} status={status} />

      <section aria-labelledby="agents-h" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 id="agents-h" className="text-base font-semibold text-slate-900">Agents</h2>
          {ctx.who.isAdmin || canPage(ctx.who, "settings") ? <Link href="/settings?tab=agents" className="text-sm font-medium text-indigo-700 hover:underline">Switch agents on or off</Link> : null}
        </div>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((a) => (
            <li key={a.key} className="card space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold text-slate-900">{a.name}</h3>
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${a.on ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : "bg-slate-100 text-slate-600 ring-slate-200"}`}>{a.on ? "On" : "Off"}</span>
              </div>
              <p className="text-sm text-slate-600">{a.does}</p>
              {a.setting ? <p className="text-xs text-slate-500">{a.n ? `${a.n} action${a.n === 1 ? "" : "s"} in the last 7 days` : "Nothing done in the last 7 days"}</p> : <p className="text-xs text-slate-500">{a.how}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section className="card" aria-labelledby="recent-h">
        <h2 id="recent-h" className="card-title">What the agents did lately</h2>
        {!recent.length ? <p className="text-sm text-slate-500">Nothing yet.</p> : (
          <ul className="divide-y divide-slate-900/5">
            {recent.map((h, i) => (
              <li key={i} className="py-2 text-sm">
                <span className="font-medium text-slate-900">{h.agent}</span> · {h.action}{h.ref ? ` · ${h.ref}` : ""}
                {h.note ? <span className="block text-slate-600">{h.note}</span> : null}
                <span className="block text-xs text-slate-500">{fmtDateTime(h.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={`rounded-xl px-4 py-3 text-sm ring-1 ${tone}`} aria-label="Gemini connection">
        <b>Gemini ({status.model}):</b> {status.message} <span className="text-xs opacity-75">Checked {fmtDateTime(status.checkedAt)}.</span>
      </section>
    </div>
  );
}
