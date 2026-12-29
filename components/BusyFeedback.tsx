"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { formId } from "./form-id";

/**
 * Instant feedback on every tap, app-wide: a button that saves shows a spinner and cannot be pressed twice,
 * and a thin bar runs along the top while the next page loads. Both stop as soon as the page changes or its
 * answer arrives. A slow save says so after 15 seconds and frees the button after a minute; every save carries a key
 * that stays the same until it is answered, so pressing again never saves twice (lib/once.ts).
 * Forms handled on the page itself (the chat box, filters) are left alone.
 */
export function newKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
const KEYS = "mr-once";
const here = () => location.pathname + location.search;
/** The key of this form's save: the same one until the address changes, which every answer does. */
function keyFor(form: HTMLFormElement, btn: HTMLButtonElement | null): string {
  const id = `${formId(form)}|${btn?.name ? `${btn.name}=${btn.value}` : ""}|${btn?.textContent?.trim() || ""}`; // Approve or Reject, Close or Cancel: different saves
  let saved: { url: string; keys: Record<string, string> } | null = null;
  try { saved = JSON.parse(sessionStorage.getItem(KEYS) || "null"); } catch { /* start again */ }
  if (saved?.url !== here()) saved = { url: here(), keys: {} };
  const key = (saved.keys[id] ??= newKey());
  try { sessionStorage.setItem(KEYS, JSON.stringify(saved)); } catch { /* storage off: no repeat check after a reload */ }
  return key;
}

export default function BusyFeedback() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [loading, setLoading] = useState(false);
  const busy = useRef<HTMLButtonElement[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [slow, setSlow] = useState(false);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    setLoading(false);
    setSlow(false);
    for (const b of busy.current) { b.removeAttribute("aria-busy"); b.disabled = false; }
    busy.current = [];
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (slowTimer.current) { clearTimeout(slowTimer.current); slowTimer.current = null; }
  };
  const start = (save = false) => {
    setLoading(true);
    if (timer.current) clearTimeout(timer.current);
    if (slowTimer.current) clearTimeout(slowTimer.current);
    slowTimer.current = save ? setTimeout(() => setSlow(true), 15000) : null;
    timer.current = setTimeout(stop, save ? 60000 : 15000);
  };

  // A new page: everything is done.
  useEffect(() => {
    stop();
    try { if (JSON.parse(sessionStorage.getItem(KEYS) || "null")?.url !== here()) sessionStorage.removeItem(KEYS); } catch { /* storage off */ }
  }, [pathname, search]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (form.target === "_blank" || form.dataset.nobusy !== undefined) return;
      const isPost = () => form.method.toLowerCase() === "post" || /^javascript:/i.test(form.getAttribute("action") || "");
      const btn = (e.submitter as HTMLButtonElement | null) || form.querySelector<HTMLButtonElement>("button[type=submit], button:not([type])");
      if (isPost()) {
        let k = form.querySelector<HTMLInputElement>("input[name=once]");
        if (!k) { k = document.createElement("input"); k.type = "hidden"; k.name = "once"; form.append(k); }
        k.value = keyFor(form, btn);
      }
      // Decided once every handler has run: a form the page handles itself (the chat box: it cancels the submit,
      // and is not a POST) is not a save. A server action form is a POST that React sends itself.
      setTimeout(() => {
        const serverAction = isPost();
        if (e.defaultPrevented && !serverAction) return;
        if (btn && btn.isConnected) {
          btn.setAttribute("aria-busy", "true");
          btn.disabled = true; // a second tap does nothing
          busy.current.push(btn);
        }
        start(serverAction);
      }, 0);
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
      if (url.pathname === location.pathname && url.search === location.search) return; // same page or an in-page link
      start();
    };
    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("click", onClick, true);
    window.addEventListener("mr-stop", stop); // the error page came instead of an answer
    return () => { window.removeEventListener("mr-stop", stop); document.removeEventListener("submit", onSubmit, true); document.removeEventListener("click", onClick, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!loading) return null;
  return (
    <>
      <div className="busy-bar" role="progressbar" aria-label="Loading" />
      {slow && <div role="status" className="fixed inset-x-4 top-3 z-50 mx-auto max-w-md rounded-xl bg-slate-900 px-4 py-3 text-center text-sm text-white shadow-xl">Still sending. The internet is slow. Keep this page open.</div>}
    </>
  );
}
