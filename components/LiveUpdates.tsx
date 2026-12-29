"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { RefreshCw, X } from "lucide-react";

const EVERY = 10000; // ms: light enough for shared hosting

/**
 * Keeps an open page up to date without reloading: when something changed on the server (someone approved
 * from an email, goods were received…), the page is drawn again in place. While a form is being filled in
 * or a dialog is open, nothing moves; a notice offers the update instead.
 */
export default function LiveUpdates({ version }: { version: string }) {
  const router = useRouter();
  const seen = useRef(version);
  const dirty = useRef(false);
  const dismissed = useRef(false); // "Dismiss" holds until the form is sent or the page changes
  const pathname = usePathname();
  const [waiting, setWaiting] = useState(false);
  const [, startTransition] = useTransition();

  const refresh = useCallback(() => {
    setWaiting(false);
    dirty.current = false;
    startTransition(() => router.refresh());
  }, [router]);

  // The page was drawn again (own action, navigation or refresh): that version is now on screen.
  useEffect(() => { seen.current = version; setWaiting(false); }, [version]);
  // Another page: whatever was half-typed on the last one is gone.
  useEffect(() => { dirty.current = false; dismissed.current = false; setWaiting(false); }, [pathname]);

  useEffect(() => {
    const onInput = (e: Event) => { if ((e.target as HTMLElement)?.closest?.("main form, [role=dialog] form")) dirty.current = true; };
    const clear = () => { dirty.current = false; dismissed.current = false; };
    document.addEventListener("input", onInput);
    document.addEventListener("submit", clear);
    return () => { document.removeEventListener("input", onInput); document.removeEventListener("submit", clear); };
  }, []);

  useEffect(() => {
    let stopped = false, busy = false;
    const check = async () => {
      if (stopped || busy || document.hidden || document.querySelector('button[aria-busy="true"]')) return; // a save is on its way: its answer redraws the page
      busy = true;
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        if (res.status === 401) { stopped = true; return; } // signed out elsewhere: the next click goes to sign-in
        const { v } = await res.json();
        if (!stopped && v && v !== seen.current) {
          const dialog = !!document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');
          if (dirty.current || dialog) { if (!dismissed.current) setWaiting(true); }
          else { seen.current = v; refresh(); }
        }
      } catch { /* server restarting or Wi-Fi gone: try again next time */ } finally { busy = false; }
    };
    const t = setInterval(check, EVERY);
    const onShow = () => { if (!document.hidden) check(); };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => { stopped = true; clearInterval(t); document.removeEventListener("visibilitychange", onShow); window.removeEventListener("focus", onShow); };
  }, [refresh]);

  if (!waiting) return null;
  return (
    <div role="status" className="fixed inset-x-4 top-3 z-50 mx-auto flex lg:top-auto lg:bottom-4 max-w-md items-center gap-3 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-xl print:hidden">
      <span className="flex-1">Something changed while you were typing. Save your form first, or update now.</span>
      <button type="button" className="flex items-center gap-1.5 rounded-lg bg-white px-3 py-2.5 font-medium text-slate-900" onClick={refresh}><RefreshCw className="size-4" aria-hidden />Update</button>
      <button type="button" className="tap" aria-label="Dismiss" onClick={() => { dismissed.current = true; setWaiting(false); }}><X className="size-4" aria-hidden /></button>
    </div>
  );
}
