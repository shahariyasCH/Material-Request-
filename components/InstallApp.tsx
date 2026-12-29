"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Dialog } from "radix-ui";
import { AppWindow, Compass, Download, EllipsisVertical, Share, Smartphone, SquarePlus, X, type LucideIcon } from "lucide-react";
import { installKind, type InstallKind } from "@/lib/install";

type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
type InstallWindow = Window & { __mrInstall?: PromptEvent | null; __mrInstalled?: boolean };
const win = () => window as InstallWindow;

/** Running as the installed app (from the home screen), not in a browser tab. */
export const standalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

/** Registers the service worker once, so the installed app shows a friendly page when offline. */
export function useServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || location.hostname === "localhost") return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
}

// "app": this is the installed app, nothing to install. "offer": the browser's own install box is ready.
// "had": installed from this browser before. "steps": show the person how. "": not known yet (server).
type Mode = "" | "app" | "offer" | "had" | "steps";
let wasApp = false; // full screen (F11) in the installed app stops matching "standalone": remember it
function mode(): Mode {
  if (standalone()) wasApp = true;
  if (wasApp || win().__mrInstalled) return "app";
  if (win().__mrInstall) return "offer";
  try { if (localStorage.getItem("mr-installed")) return "had"; } catch { /* private window */ }
  return "steps";
}
function subscribe(cb: () => void) {
  const mq = window.matchMedia("(display-mode: standalone)");
  window.addEventListener("mr-install", cb);
  mq.addEventListener?.("change", cb);
  return () => { window.removeEventListener("mr-install", cb); mq.removeEventListener?.("change", cb); };
}
const useMode = () => useSyncExternalStore<Mode>(subscribe, mode, () => "");

type Step = { icon: LucideIcon; text: React.ReactNode };
const STEPS: Record<InstallKind, { title: string; steps: Step[] }> = {
  ios: { title: "Install on your iPhone or iPad", steps: [
    { icon: Share, text: <>Tap <b>Share</b>. On newer iPhones, tap <b>•••</b> first.</> },
    { icon: SquarePlus, text: <>Scroll down, tap <b>Add to Home Screen</b>, then <b>Add</b>. Not there? Open this page in <b>Safari</b>.</> },
  ] },
  android: { title: "Install on your phone or tablet", steps: [
    { icon: EllipsisVertical, text: <>Open the browser menu (<b>⋮</b> or <b>≡</b>).</> },
    { icon: SquarePlus, text: <>Tap <b>Install app</b> or <b>Add to Home screen</b> (Samsung: <b>Add page to</b>), then confirm.</> },
  ] },
  inapp: { title: "Open in your browser first", steps: [
    { icon: EllipsisVertical, text: <>Open this window&apos;s menu and choose <b>Open in browser</b>.</> },
    { icon: Download, text: <>Then tap <b>Install app</b> there.</> },
  ] },
  chrome: { title: "Install on this computer", steps: [
    { icon: EllipsisVertical, text: <>Open Chrome&apos;s menu (<b>⋮</b>, top right).</> },
    { icon: AppWindow, text: <>Choose <b>Cast, save and share</b>, then <b>Install page as app</b>.</> },
  ] },
  edge: { title: "Install on this computer", steps: [
    { icon: EllipsisVertical, text: <>Open Edge&apos;s menu (<b>…</b>, top right).</> },
    { icon: AppWindow, text: <>Choose <b>Apps</b> (it may be under <b>More tools</b>), then <b>Install this site as an app</b>.</> },
  ] },
  "mac-safari": { title: "Install on this Mac", steps: [
    { icon: Share, text: <>In Safari&apos;s <b>File</b> menu, choose <b>Add to Dock</b>.</> },
    { icon: AppWindow, text: <>Press <b>Add</b>, then open it from the Dock.</> },
  ] },
  other: { title: "Use Chrome or Edge to install", steps: [
    { icon: Compass, text: <>This browser may not install apps. Open this page in <b>Chrome</b> or <b>Edge</b>.</> },
    { icon: Download, text: <>Then press <b>Install app</b> there.</> },
  ] },
};

let asking = false; // the browser's install box is open: a second tap must not open the steps behind it

/** The browser's own install box when it offers one; otherwise the steps for this device. */
function useInstall() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<InstallKind>("other");
  const from = useRef<HTMLElement | null>(null);
  async function install(e: React.MouseEvent<HTMLElement>) {
    if (asking) return;
    from.current = e.currentTarget;
    const offer = win().__mrInstall;
    if (offer) {
      win().__mrInstall = null; // an offer works once
      asking = true;
      try {
        await offer.prompt();
        await offer.userChoice;
        window.dispatchEvent(new Event("mr-install"));
        return;
      } catch { window.dispatchEvent(new Event("mr-install")); /* the browser took its offer back: show the steps */ }
      finally { asking = false; }
    }
    setKind(installKind(navigator.userAgent, navigator.maxTouchPoints));
    setOpen(true);
  }
  const { title, steps } = STEPS[kind];
  const dialog = (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-50 bg-slate-900/40" />
        <Dialog.Content onCloseAutoFocus={(e) => { e.preventDefault(); from.current?.focus(); }}
          className="fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+16px)] z-50 mx-auto max-w-sm rounded-2xl bg-white p-5 text-left shadow-pop focus:outline-none lg:top-1/2 lg:bottom-auto lg:-translate-y-1/2">
          <Dialog.Title className="pr-10 text-base font-semibold text-slate-900">{title}</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-slate-600">Two steps, then it opens from its own icon like any app.</Dialog.Description>
          <ol className="mt-4 space-y-3 text-[15px] text-slate-800">
            {steps.map((s, i) => (
              <li key={i} className="flex items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100"><s.icon className="size-5 text-indigo-600" aria-hidden /></span>
                <span>{s.text}</span>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-sm text-slate-600">Already installed? Look for the <b>Procurement</b> icon on this device.</p>
          <Dialog.Close className="btn btn-primary mt-5 w-full justify-center">Got it</Dialog.Close>
          <Dialog.Close className="btn btn-ghost btn-sm absolute top-3 right-3" aria-label="Close"><X className="size-4" aria-hidden /></Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
  return { install, dialog };
}

/** "Install app" button: always there in a browser, never inside the installed app. */
export default function InstallApp({ className = "" }: { className?: string }) {
  const m = useMode();
  const { install, dialog } = useInstall();
  if (m === "" || m === "app") return null;
  return (
    <>
      <button type="button" onClick={install} className={`btn ${className}`}><Download className="size-4" aria-hidden /> Install app</button>
      {dialog}
    </>
  );
}

/** Home screen card on phones and tablets (computers have the button in the sidebar). Gone once installed. */
export function InstallBanner() {
  const m = useMode();
  const { install, dialog } = useInstall();
  if (m !== "offer" && m !== "steps") return null;
  return (
    <section className="card flex items-center gap-3 lg:hidden max-lg:py-3">
      <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-indigo-50 text-indigo-700"><Smartphone className="size-6" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold text-slate-900">Install the app</h2>
        <p className="text-sm text-slate-600">Opens from your phone screen.</p>
      </div>
      <button type="button" onClick={install} className="btn btn-primary shrink-0">Install</button>
      {dialog}
    </section>
  );
}
