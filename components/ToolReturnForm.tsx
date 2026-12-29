"use client";

import { useState } from "react";
import { Camera, CircleCheck, CircleX, Wrench } from "lucide-react";
import PhotoInput from "@/components/PhotoInput";
import { toolReturnAction } from "@/app/actions";

const CHOICES = [
  { v: "good", label: "Good", icon: CircleCheck, on: "border-emerald-500 bg-emerald-50 text-emerald-800" },
  { v: "damaged", label: "Damaged", icon: Wrench, on: "border-amber-500 bg-amber-50 text-amber-900" },
  { v: "lost", label: "Lost", icon: CircleX, on: "border-rose-500 bg-rose-50 text-rose-800" },
] as const;
type Cond = (typeof CHOICES)[number]["v"];
const AFTER: Record<Cond, string> = {
  good: "It goes back into stock.",
  damaged: "A complaint opens. It stays out of stock until it is fixed.",
  lost: "It is written off.",
};

/** One tool comes back: how it is (three big buttons), how many when there is more than one, and a photo. */
export default function ToolReturnForm({ source, issueId, lineId, out, unit }: { source: "issue" | "request"; issueId?: number; lineId: number; out: number; unit: string }) {
  const [cond, setCond] = useState<Cond>("good");
  const id = `${source}-${lineId}`;
  const many = Math.abs(out - 1) > 1e-9;
  return (
    <form action={toolReturnAction} className="space-y-3 rounded-2xl bg-slate-50 p-3">
      <input type="hidden" name="source" value={source} />
      <input type="hidden" name="issue_id" value={issueId ?? ""} />
      <input type="hidden" name="line_id" value={lineId} />
      <fieldset>
        <legend className="label">How is it?</legend>
        <div className="grid grid-cols-3 gap-2">
          {CHOICES.map((c) => (
            <label key={c.v} className={`flex min-h-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 text-[15px] font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-indigo-600 ${cond === c.v ? c.on : "border-slate-200 bg-white text-slate-700"}`}>
              <input type="radio" name="condition" value={c.v} checked={cond === c.v} onChange={() => setCond(c.v)} className="sr-only" />
              <c.icon className="size-6" aria-hidden />{c.label}
            </label>
          ))}
        </div>
        <p className="mt-1.5 text-sm text-slate-600" role="status">{AFTER[cond]}</p>
      </fieldset>
      {many && (
        <div>
          <label className="label" htmlFor={`q-${id}`}>How many ({unit})</label>
          <input id={`q-${id}`} name="qty" className="input" inputMode="decimal" defaultValue={String(Math.round(out * 1000) / 1000)} required />
        </div>
      )}
      <div>
        <label className="label" htmlFor={`n-${id}`}>{cond === "good" ? "Note" : cond === "damaged" ? "What is wrong with it? *" : "What happened? *"}</label>
        <input id={`n-${id}`} name="note" className="input" required={cond !== "good"} maxLength={300} />
      </div>
      <div className={cond === "lost" ? "hidden" : ""}>
        <label className="label flex items-center gap-1.5" htmlFor={`p-${id}`}><Camera className="size-4" aria-hidden />Photo of the tool now *</label>
        <PhotoInput id={`p-${id}`} name="photo" accept="image/jpeg,image/png,image/webp" capture="environment" required={cond !== "lost"} disabled={cond === "lost"} className="input py-2" />
      </div>
      <button type="submit" className="btn btn-primary min-h-12 w-full justify-center text-[16px]">Save return</button>
    </form>
  );
}
