"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** A link to copy and send by WhatsApp or email (the supplier's upload link). `path` is made absolute in the browser. */
export default function CopyLink({ path, label }: { path: string; label: string }) {
  const [done, setDone] = useState(false);
  const url = typeof window === "undefined" ? path : `${window.location.origin}${path}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input readOnly value={url} aria-label={label} className="input min-w-0 flex-1 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} suppressHydrationWarning />
      <button type="button" className="btn btn-sm" onClick={async () => {
        try { await navigator.clipboard.writeText(`${window.location.origin}${path}`); setDone(true); setTimeout(() => setDone(false), 2000); } catch { /* the box can still be selected */ }
      }}>
        {done ? <Check className="size-4 text-emerald-600" aria-hidden /> : <Copy className="size-4" aria-hidden />}{done ? "Copied" : "Copy link"}
      </button>
    </div>
  );
}
