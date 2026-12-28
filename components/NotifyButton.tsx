"use client";

import { useEffect, useState } from "react";
import { Bell, BellOff, BellRing } from "lucide-react";

type State = "loading" | "unsupported" | "ios-install" | "denied" | "off" | "on";

const standalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

function keyBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const device = () => {
  const ua = navigator.userAgent;
  const os = /android/i.test(ua) ? "Android" : /iphone|ipad|ipod/i.test(ua) ? "iPhone/iPad" : /windows/i.test(ua) ? "Windows" : /mac/i.test(ua) ? "Mac" : "Device";
  const br = /edg\//i.test(ua) ? "Edge" : /samsungbrowser/i.test(ua) ? "Samsung Internet" : /chrome|crios/i.test(ua) ? "Chrome" : /firefox|fxios/i.test(ua) ? "Firefox" : /safari/i.test(ua) ? "Safari" : "";
  return [os, br].filter(Boolean).join(" · ");
};
const post = async (body: unknown) => {
  const r = await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string };
};
async function registration() {
  return (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register("/sw.js"));
}

/** Where this phone stands, and turning notifications on and off. */
function usePush() {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        return setState(isIos() && !standalone() ? "ios-install" : "unsupported");
      }
      if (Notification.permission === "denied") return setState("denied");
      try {
        const sub = await (await registration()).pushManager.getSubscription();
        if (sub) { setState("on"); post({ action: "subscribe", sub: sub.toJSON(), device: device(), quiet: true }).catch(() => {}); }
        else setState("off");
      } catch { setState("unsupported"); }
    })();
  }, []);

  async function turnOn() {
    setBusy(true); setMsg("");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setState(perm === "denied" ? "denied" : "off"); return; }
      const reg = await registration();
      await navigator.serviceWorker.ready;
      const { key } = await (await fetch("/api/push")).json();
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      const r = await post({ action: "subscribe", sub: sub.toJSON(), device: device() });
      if (!r.ok) throw new Error(r.message || "The app could not save this phone.");
      setState("on");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not turn notifications on.");
    } finally { setBusy(false); }
  }
  async function turnOff() {
    setBusy(true); setMsg("");
    try {
      const sub = await (await registration()).pushManager.getSubscription();
      if (sub) { await post({ action: "unsubscribe", endpoint: sub.endpoint }); await sub.unsubscribe(); }
      setState("off");
    } finally { setBusy(false); }
  }
  async function test() {
    setBusy(true);
    const r = await post({ action: "test" }).catch(() => ({ message: "Could not reach the app." }));
    setMsg(r.message || ""); setBusy(false);
  }
  return { state, busy, msg, turnOn, turnOff, test };
}

/** Home screen card: shown only while this phone can get notifications but has not turned them on. */
export function NotifyBanner() {
  const p = usePush();
  if (p.state !== "off" && p.state !== "ios-install") return null;
  return (
    <section className="card flex items-center gap-4">
      <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-amber-50 text-amber-700"><BellRing className="size-6" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold text-slate-900">Get alerts on this phone</h2>
        <p className="text-sm text-slate-600">
          {p.state === "ios-install"
            ? "First add the app to your Home Screen (Share → Add to Home Screen), open it from there, then turn alerts on."
            : "Approvals and updates pop up like a message. Free, no WhatsApp needed."}
        </p>
        {p.msg && <p role="alert" className="mt-1 text-sm text-rose-700">{p.msg}</p>}
      </div>
      {p.state === "off" && <button type="button" onClick={p.turnOn} disabled={p.busy} className="btn btn-primary shrink-0">{p.busy ? "…" : "Turn on"}</button>}
    </section>
  );
}

/** Settings row (gear sheet, account menu): on / off for this phone, and a test. */
export default function NotifyButton() {
  const p = usePush();
  if (p.state === "loading") return null;
  return (
    <div className="space-y-2 rounded-2xl border border-slate-200 p-3">
      <div className="flex items-center gap-3">
        {p.state === "on" ? <Bell className="size-5 text-emerald-600" aria-hidden /> : <BellOff className="size-5 text-slate-400" aria-hidden />}
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-slate-900">Notifications on this device</div>
          <div className="text-xs text-slate-500">
            {p.state === "on" ? "On" : p.state === "off" ? "Off"
              : p.state === "denied" ? "Blocked: allow notifications for this app in the phone's settings"
              : p.state === "ios-install" ? "Add the app to your Home Screen first, then open it from there"
              : "This browser cannot show notifications"}
          </div>
        </div>
        {p.state === "off" && <button type="button" onClick={p.turnOn} disabled={p.busy} className="btn btn-sm btn-primary">Turn on</button>}
        {p.state === "on" && <button type="button" onClick={p.turnOff} disabled={p.busy} className="btn btn-sm">Turn off</button>}
      </div>
      {p.state === "on" && <button type="button" onClick={p.test} disabled={p.busy} className="btn btn-sm w-full justify-center">Send a test notification</button>}
      {p.msg && <p role="status" className="text-xs text-slate-600">{p.msg}</p>}
    </div>
  );
}
