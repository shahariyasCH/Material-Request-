"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, PackageOpen } from "lucide-react";
import Combo from "@/components/Combo";
import { qtyFmt } from "@/lib/shared";
import { SHOWN } from "@/lib/units";

export type ReceiveLine = {
  id: number; description: string; unit: string; qty: number; received: number; rest: number;
  has_expiry: number; note: string;
};

type Check = { typed: number; over: { l: ReceiveLine; q: number }[]; left: { l: ReceiveLine; q: number }[] };

/**
 * The lines of the receive form. The "Arrived now" boxes start EMPTY: the store keeper types what was counted off the truck,
 * so a half delivery can never be saved as the full order by just pressing Save.
 * Below the table a note says, while typing, whether this is a part delivery (and what will still be expected),
 * the whole order, or more than is left on the LPO. The boxes stay plain form inputs, so the delivery-note reader can fill them.
 */
export default function ReceiveLines({ lines, reasons, today }: { lines: ReceiveLine[]; reasons: string[]; today: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [c, setC] = useState<Check>({ typed: 0, over: [], left: lines.map((l) => ({ l, q: l.rest })) });
  const recount = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const val = (name: string) => Number(el.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value || 0) || 0;
    let typed = 0;
    const over: Check["over"] = [];
    const left: Check["left"] = [];
    for (const l of lines) {
      const q = val(`qty_${l.id}`);
      if (q > 0 || val(`rej_${l.id}`) > 0) typed++;
      if (q > l.rest + SHOWN) over.push({ l, q: q - l.rest });
      else if (l.rest - q > (q > 0 ? SHOWN : 1e-9)) left.push({ l, q: l.rest - q });
    }
    setC({ typed, over, left });
  }, [lines]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Recount just after the event, not during it: an update in the middle of React's own handling of a typed
    // character would put the old value back into the boxes that React controls (the reject reason).
    let t: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(t); t = setTimeout(recount, 0); };
    el.addEventListener("input", later);
    el.addEventListener("change", later);
    return () => { clearTimeout(t); el.removeEventListener("input", later); el.removeEventListener("change", later); };
  }, [recount]);
  const list = (xs: { l: ReceiveLine; q: number }[]) => xs.map((x) => `${qtyFmt(x.q)} ${x.l.unit} ${x.l.description}`).join(", ");

  return (
    <div ref={box} className="space-y-4">
      <section className="card overflow-x-auto">
        <table className="tbl tbl-stack">
          <thead><tr><th>Item</th><th>Still to come</th><th>Arrived now (count it)</th><th>Rejected / damaged</th><th>Reason</th><th>Batch / mfg date</th><th>Expiry date</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td>{l.description}<div className="text-xs text-slate-500">{l.note}{l.has_expiry ? " · shelf-life item: batch or expiry date required" : ""}</div></td>
                <td className="whitespace-nowrap"><b>{qtyFmt(l.rest)} {l.unit}</b>
                  <div className="text-xs text-slate-500">of {qtyFmt(l.qty)} ordered{l.received > 0 ? <> · <span className="font-medium text-amber-700">{qtyFmt(l.received)} already received</span></> : null}</div></td>
                <td><input name={`qty_${l.id}`} data-rest={l.rest} type="number" step="any" min="0" inputMode="decimal" placeholder="Count" className="input w-28" aria-label={`Arrived now: ${l.description}`} /></td>
                <td><input name={`rej_${l.id}`} type="number" step="any" min="0" inputMode="decimal" className="input w-20" aria-label="Rejected" /></td>
                <td><Combo name={`rr_${l.id}`} options={reasons} inline placeholder="Pick or type, e.g. wet bags" aria-label="Reject reason" /></td>
                <td><input name={`batch_${l.id}`} type="date" className="input" aria-label="Batch date" disabled={!l.has_expiry} /></td>
                <td><input name={`exp_${l.id}`} type="date" min={today} className="input" aria-label="Expiry date" disabled={!l.has_expiry} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <div role="status" aria-live="polite" data-testid="receive-check">
        {c.over.length ? (
          <p className="flex items-start gap-2 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-900 ring-1 ring-rose-200">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span><b>More than this LPO still expects:</b> {list(c.over)} extra. Do not accept the extra. Put it under “Rejected” with a reason, or call purchasing before unloading.</span>
          </p>
        ) : !c.typed ? (
          <p className="flex items-start gap-2 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-700 ring-1 ring-slate-200">
            <PackageOpen className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>Count the goods on the truck and type what actually arrived. Leave a line empty if none of it came.</span>
          </p>
        ) : c.left.length ? (
          <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span><b>This is a PART delivery.</b> After saving, still to come: <b>{list(c.left)}</b>. The LPO stays open, and the people involved are emailed so the next truck is expected.</span>
          </p>
        ) : (
          <p className="flex items-start gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900 ring-1 ring-emerald-200">
            <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span><b>Whole order.</b> Everything on this LPO will be received.</span>
          </p>
        )}
      </div>
    </div>
  );
}
