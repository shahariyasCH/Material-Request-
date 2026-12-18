"use client";
import { Switch } from "@base-ui/react/switch";

/** Base UI Switch that posts `value` under `name` when on (and nothing when off), with a visible label and hint. */
export default function Toggle({ name, value = "1", defaultChecked, label, hint }: { name: string; value?: string; defaultChecked?: boolean; label: string; hint?: React.ReactNode }) {
  const id = `sw-${name}`;
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5">
      <div>
        <label htmlFor={id} className="text-sm font-medium text-slate-900">{label}</label>
        {hint && <div className="text-xs text-slate-500">{hint}</div>}
      </div>
      <Switch.Root id={id} name={name} value={value} defaultChecked={defaultChecked}
        className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full bg-slate-300 p-0.5 outline-none transition focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 data-[checked]:bg-indigo-600">
        <Switch.Thumb className="block size-5 rounded-full bg-white shadow-sm transition-transform data-[checked]:translate-x-5" />
      </Switch.Root>
    </div>
  );
}
