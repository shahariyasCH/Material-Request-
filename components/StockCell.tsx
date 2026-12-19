"use client";
import { Popover } from "radix-ui";
import { Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useFormStatus } from "react-dom";
import { stockMoveAction } from "@/app/actions";
import { qtyFmt } from "@/lib/shared";

function SaveButton() {
  const { pending } = useFormStatus();
  return <button className="btn btn-primary btn-sm" type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</button>;
}

/** A store's balance in the Stock table. The store's keeper (or a manager) can click it and type the counted quantity. */
export default function StockCell({ value, itemId, itemName, unit, siteId, storeName, editable }: {
  value: number; itemId: number; itemName: string; unit: string; siteId: number; storeName: string; editable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const sp = useSearchParams();
  // After saving, the page comes back with a new ?ok= or ?err= message: close the box then.
  useEffect(() => setOpen(false), [sp]);
  const shown = value ? qtyFmt(value) : <span className="text-slate-300">0</span>;
  if (!editable) return <>{shown}</>;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`Edit ${itemName} at ${storeName} (now ${qtyFmt(value)} ${unit})`}
          className="group inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 tabular-nums max-md:min-h-10 max-md:min-w-16 max-md:bg-slate-50 max-md:px-3 max-md:ring-1 max-md:ring-slate-200 hover:bg-indigo-50 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-500">
          <Pencil className="size-3 text-slate-300 opacity-0 transition-opacity [@media(pointer:coarse)]:text-slate-400 [@media(pointer:coarse)]:opacity-100 max-md:text-slate-400 max-md:opacity-100 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />
          {shown}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-[min(20rem,calc(100vw-2rem))] rounded-xl bg-white p-4 text-left shadow-lg ring-1 ring-slate-900/10">
          <form action={stockMoveAction} className="space-y-3">
            <div>
              <div className="text-sm font-semibold text-slate-900">{itemName}</div>
              <div className="text-xs text-slate-500">{storeName} · now {qtyFmt(value)} {unit}</div>
            </div>
            <input type="hidden" name="item_id" value={itemId} />
            <input type="hidden" name="site_id" value={siteId} />
            <input type="hidden" name="kind" value="count" />
            <input type="hidden" name="tab" value={sp.get("tab") || ""} />
            <div>
              <label className="label" htmlFor={`sc_q_${itemId}_${siteId}`}>Quantity in store ({unit})</label>
              <input id={`sc_q_${itemId}_${siteId}`} name="qty" type="number" step="any" min="0" required autoFocus defaultValue={value || 0} className="input" />
            </div>
            <div>
              <label className="label" htmlFor={`sc_r_${itemId}_${siteId}`}>Reason</label>
              <input id={`sc_r_${itemId}_${siteId}`} name="reason" required placeholder="Count, damage, found…" className="input" />
            </div>
            <p className="hint">The difference is saved as an adjustment in the ledger.</p>
            <div className="flex justify-end gap-2">
              <Popover.Close asChild><button type="button" className="btn btn-sm">Cancel</button></Popover.Close>
              <SaveButton />
            </div>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
