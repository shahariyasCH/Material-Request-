"use client";
import { useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { Download, Share, SquarePlus, X } from "lucide-react";

type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

/** Running as the installed app (from the home screen), not in a browser tab. */
const installed = () =>
  typeof window !== "undefined" &&
  (window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true);
const isIos = () => typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);

/** Registers the service worker once, so the installed app shows a friendly page when offline. */
export function useServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || location.hostname === "localhost") return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
}

/**
 * "Install app" button: Android/desktop Chrome and Edge get the browser's own install box; iPhone gets the two taps
 * (Share → Add to Home Screen). Hidden once the app is installed, and where the browser cannot install it.
 */
export default function InstallApp({ className = "" }: { className?: string }) {
  const [prompt, setPrompt] = useState<PromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [done, setDone] = useState(true);

  useEffect(() => {
    setDone(installed());
    setIos(isIos());
    const onPrompt = (e: Event) => { e.preventDefault(); setPrompt(e as PromptEvent); };
    const onInstalled = () => { setDone(true); setPrompt(null); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => { window.removeEventListener("beforeinstallprompt", onPrompt); window.removeEventListener("appinstalled", onInstalled); };
  }, []);

  if (done || (!prompt && !ios)) return null;

  const button = (onClick?: () => void) => (
    <button type="button" onClick={onClick} className={`btn btn-sm ${className}`}>
      <Download className="size-4" aria-hidden /> Install app
    </button>
  );

  if (prompt) {
    return button(async () => {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      if (outcome === "accepted") setDone(true);
      setPrompt(null);
    });
  }

  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>{button()}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-50 bg-slate-900/40" />
        <Dialog.Content className="fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+16px)] z-50 mx-auto max-w-sm rounded-2xl bg-white p-5 shadow-pop focus:outline-none">
          <Dialog.Title className="text-base font-semibold text-slate-900">Install on your iPhone</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-slate-600">Two taps in Safari, then it opens from your home screen like any app.</Dialog.Description>
          <ol className="mt-4 space-y-3 text-[15px] text-slate-800">
            <li className="flex items-center gap-3"><span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100"><Share className="size-5 text-indigo-600" aria-hidden /></span> Tap <b>Share</b> at the bottom of Safari.</li>
            <li className="flex items-center gap-3"><span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100"><SquarePlus className="size-5 text-indigo-600" aria-hidden /></span> Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li>
          </ol>
          <Dialog.Close className="btn btn-primary mt-5 w-full">Got it</Dialog.Close>
          <Dialog.Close className="btn btn-ghost btn-sm absolute top-3 right-3" aria-label="Close"><X className="size-4" aria-hidden /></Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
