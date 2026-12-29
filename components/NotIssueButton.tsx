"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Dialog } from "radix-ui";
import { Ban, X } from "lucide-react";
import { notIssueAction } from "@/app/actions";

type Line = { id: number; description: string; ready: string; unit: string };

/** Issue to Site: "Not issue" opens a small box: which lines stay in the store, and why. */
export default function NotIssueButton({ requestId, number, lines }: { requestId: number; number: string; lines: Line[] }) {
  const [open, setOpen] = useState(false);
  const sp = useSearchParams();
  // Every answer comes back with a new message in the address: close the box then, so the message can be read.
  useEffect(() => setOpen(false), [sp]);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="btn shrink-0 self-start"><Ban className="size-4" aria-hidden />Not issue</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-40 bg-slate-900/40" />
        <Dialog.Content className="anim-sheet fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-3xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-pop focus:outline-none sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[28rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-lg font-semibold text-slate-900">Not issue: {number}</Dialog.Title>
              <Dialog.Description className="mt-0.5 text-sm text-slate-500">The ticked items stay in the store. Once nothing is left, the request closes by itself.</Dialog.Description>
            </div>
            <Dialog.Close aria-label="Close" className="grid size-10 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700"><X className="size-5" aria-hidden /></Dialog.Close>
          </div>
          <form action={notIssueAction} className="mt-4 space-y-4">
            <input type="hidden" name="request_id" value={requestId} />
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium text-slate-700">Items</legend>
              {lines.map((l) => (
                <label key={l.id} className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 px-3 py-2 text-sm">
                  <input type="checkbox" name="line_ids" value={l.id} defaultChecked className="size-5" />
                  <span className="flex-1 text-slate-900">{l.description}</span>
                  <span className="tabular-nums text-slate-500">{l.ready} {l.unit}</span>
                </label>
              ))}
            </fieldset>
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700">Reason <span className="text-rose-600">*</span></span>
              <textarea name="reason" required minLength={3} maxLength={500} rows={3} className="input w-full"
                placeholder="e.g. Site cancelled the work, items kept for another job" />
            </label>
            <button type="submit" className="btn btn-primary w-full justify-center">Confirm not issue</button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
