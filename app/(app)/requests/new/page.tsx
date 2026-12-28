import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronRight, ClipboardList, Mic } from "lucide-react";
import { requireCtx } from "@/lib/auth";
import { accountsOnly, canRaise, positionOf } from "@/lib/queries";
import { requestFormData } from "@/lib/forms";
import { assistantReady } from "@/lib/assistant";
import { Flash, PageHead } from "@/components/ui";
import RequestForm from "@/components/RequestForm";

export default async function NewRequestPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  // Only Owner/Admin and people ticked "Raise requests" on the Users page (the buttons are hidden for everyone else).
  if (!canRaise(ctx.who)) redirect(accountsOnly(ctx.who) ? "/accounts" : "/requests?err=You cannot raise requests. Ask the Owner/Admin to tick “Raise requests” for you on the Users page.");
  const sp = await searchParams;
  if (!sp.manual) {
    // First a choice: chat (say or type it) or the full form.
    const ready = assistantReady();
    return (
      <div className="mx-auto max-w-xl">
        <PageHead title="New material request" sub="How do you want to make it?" />
        <Flash sp={sp} />
        <div className="grid gap-4">
          <Link href="/requests/new/chat" className="group flex min-h-24 items-center gap-4 rounded-2xl bg-indigo-700 p-5 text-white shadow-card transition hover:bg-indigo-800">
            <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-white/15"><Mic className="size-7" aria-hidden /></span>
            <span className="min-w-0 flex-1">
              <span className="block font-display text-[22px] leading-tight font-semibold">Chat request</span>
              <span className="mt-0.5 block text-[15px] text-indigo-100">Say or type what you need.{ready ? "" : " (Switched off.)"}</span>
            </span>
            <ChevronRight className="size-6 shrink-0 opacity-70 transition group-hover:translate-x-0.5" aria-hidden />
          </Link>
          <Link href="/requests/new?manual=1" className="card group flex min-h-24 items-center gap-4 p-5 transition hover:shadow-md">
            <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-indigo-100 text-indigo-700"><ClipboardList className="size-7" aria-hidden /></span>
            <span className="min-w-0 flex-1">
              <span className="block font-display text-[22px] leading-tight font-semibold text-slate-900">Manual request</span>
              <span className="mt-0.5 block text-[15px] text-slate-500">Fill in the form yourself.</span>
            </span>
            <ChevronRight className="size-6 shrink-0 text-slate-400 transition group-hover:translate-x-0.5" aria-hidden />
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div>
      <PageHead title="New material request (MRF)" sub="Saved as a draft first. The MRF number is given when you submit." />
      <Flash sp={sp} />
      <RequestForm {...await requestFormData(ctx.cid)} role={await positionOf(ctx.cid, ctx.who.id)} />
    </div>
  );
}
