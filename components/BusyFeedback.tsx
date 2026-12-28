"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * Instant feedback on every tap, app-wide: a button that saves shows a spinner and cannot be pressed twice,
 * and a thin bar runs along the top while the next page loads. Both stop as soon as the page changes or its
 * content is drawn again, or after 15 seconds at most (so nothing stays stuck if the network drops).
 * Forms handled on the page itself (the chat box, filters) are left alone.
 */
export default function BusyFeedback() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [loading, setLoading] = useState(false);
  const busy = useRef<HTMLButtonElement[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watch = useRef<MutationObserver | null>(null);

  const stop = () => {
    setLoading(false);
    for (const b of busy.current) { b.removeAttribute("aria-busy"); b.disabled = false; }
    busy.current = [];
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    watch.current?.disconnect();
    watch.current = null;
  };
  const start = () => {
    setLoading(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(stop, 15000);
  };

  // A new page: everything is done.
  useEffect(() => { stop(); }, [pathname, search]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (form.target === "_blank" || form.dataset.nobusy !== undefined) return;
      const btn = (e.submitter as HTMLButtonElement | null) || form.querySelector<HTMLButtonElement>("button[type=submit], button:not([type])");
      // Decided once every handler has run: a form the page handles itself (the chat box: it cancels the submit,
      // and is not a POST) is not a save. A server action form is a POST that React sends itself.
      setTimeout(() => {
        const serverAction = form.method.toLowerCase() === "post" || /^javascript:/i.test(form.getAttribute("action") || "");
        if (e.defaultPrevented && !serverAction) return;
        if (btn && btn.isConnected) {
          btn.setAttribute("aria-busy", "true");
          btn.disabled = true; // a second tap does nothing
          busy.current.push(btn);
        }
        start();
        // Saved and drawn again on the same address (an error message, a changed list): done as well.
        const main = document.querySelector("main");
        if (main && !watch.current) {
          const since = Date.now();
          watch.current = new MutationObserver(() => { if (Date.now() - since > 250) stop(); });
          watch.current.observe(main, { childList: true, subtree: true, characterData: true });
        }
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
    return () => { document.removeEventListener("submit", onSubmit, true); document.removeEventListener("click", onClick, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return loading ? <div className="busy-bar" role="progressbar" aria-label="Loading" /> : null;
}
