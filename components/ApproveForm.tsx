"use client";
import { useState } from "react";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Radio } from "@base-ui/react/radio";
import { approveAction } from "@/app/actions";
import { money, qtyFmt } from "@/lib/shared";

const CHOICES = [
  { value: "approve", label: "Approve", on: "bg-emerald-600 text-white shadow-xs" },
  { value: "reject", label: "Reject", on: "bg-rose-600 text-white shadow-xs" },
  { value: "skip", label: "Later", on: "bg-white text-slate-900 shadow-xs ring-1 ring-slate-900/10" },
];

/** The per-line approval to buy (after the stock check): approve (possibly less), reject or skip each line that is not in stock. */
export default function ApproveForm({ requestId, lines, back }: { requestId: number; lines: any[]; back?: string }) {
  const pending = lines.filter((l) => l.status === "pending_approval");
  const [decision, setDecision] = useState<Record<number, string>>(() => Object.fromEntries(pending.map((l) => [l.id, "approve"])));
  if (!pending.length) return null;
  return (
    <form action={approveAction}>
      <input type="hidden" name="request_id" value={requestId} />
      {back && <input type="hidden" name="back" value={back} />}
      <ul className="divide-y divide-slate-100">
        {pending.map((l) => {
          const d = decision[l.id];
          return (
            <li key={l.id} className="grid grid-cols-1 gap-3 py-4 first:pt-0 last:pb-0 md:grid-cols-12 md:items-center">
              <div className="md:col-span-4">
                <div className="text-sm font-medium text-slate-900"><span className="text-slate-400">{l.line_no}.</span> {l.description}{l.is_tool ? <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Tool</span> : null}</div>
                <div className="text-xs text-slate-500">
                  To buy {qtyFmt(l.qty)} {l.unit} (not in stock){l.est_price > 0 ? ` · est. AED ${money(l.qty * l.est_price)}` : ""}
                  {[l.location_of_use, l.purpose].filter(Boolean).length ? ` · ${[l.location_of_use, l.purpose].filter(Boolean).join(" · ")}` : ""}
                </div>
              </div>
              <div className="md:col-span-3">
                <RadioGroup name={`d_${l.id}`} value={d} onValueChange={(v) => setDecision((s) => ({ ...s, [l.id]: String(v) }))}
                  aria-label={`Decision for line ${l.line_no}`} className="inline-flex rounded-lg bg-slate-100 p-0.5 max-md:flex">
                  {CHOICES.map((c) => (
                    <Radio.Root key={c.value} value={c.value}
                      className={`rounded-md px-3 py-1.5 text-[13px] font-medium outline-none max-md:flex max-md:min-h-11 max-md:flex-1 max-md:items-center max-md:justify-center max-md:text-sm transition focus-visible:ring-2 focus-visible:ring-indigo-500 ${d === c.value ? c.on : "text-slate-600 hover:text-slate-900"}`}>
                      {c.label}
                    </Radio.Root>
                  ))}
                </RadioGroup>
              </div>
              <div className="md:col-span-2">
                <div className={`flex items-center gap-1.5 ${d === "approve" ? "" : "opacity-40"}`}>
                  <input name={`q_${l.id}`} type="number" step="any" min="0" max={l.qty} defaultValue={l.qty} className="input w-24" aria-label={`Approved quantity for line ${l.line_no}`} />
                  <span className="text-xs text-slate-500 max-md:text-sm">{l.unit}</span>
                </div>
              </div>
              <div className="md:col-span-3">
                <input name={`r_${l.id}`} className="input" placeholder={d === "reject" ? "Reason (required)" : "Note or reason"} required={d === "reject"} aria-label={`Reject reason for line ${l.line_no}`} />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex items-center justify-end gap-3 border-t border-slate-100 pt-4 max-sm:flex-col max-sm:items-stretch">
        <span className="text-xs text-slate-500">Approve less by lowering the quantity. “Later” leaves the line pending.</span>
        <button className="btn btn-success" type="submit">Save decisions</button>
      </div>
    </form>
  );
}
