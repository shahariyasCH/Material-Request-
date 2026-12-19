"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { LoaderCircle, LocateFixed, MapPin, TriangleAlert } from "lucide-react";

type Fix = { lat: number; lng: number; acc: number; at: number };
type Site = { name: string; lat: number | null; lng: number | null; radius: number };
type State = "idle" | "busy" | "denied" | "error" | "insecure";

const GOOD_M = 20;       // stop early once the phone is this exact
const ROUGH_M = 100;     // rougher than this is Wi-Fi/network, not GPS (same limit as lib/geo.ts)
const TAKE_MS = 12_000;  // longest wait for an exact reading

function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
const fmt = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/** A brand-new position (never a remembered one): watches for up to 12 s and keeps the most exact reading. */
function takeFix(onBetter: (f: Fix) => void): Promise<{ fix: Fix | null; error?: "denied" | "error" }> {
  return new Promise((resolve) => {
    let best: Fix | null = null;
    let error: "denied" | "error" | undefined;
    let done = false;
    let id = 0;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); navigator.geolocation.clearWatch(id); resolve({ fix: best, error: best ? undefined : error || "error" }); };
    const timer = setTimeout(finish, TAKE_MS);
    id = navigator.geolocation.watchPosition((p) => {
      if (done) return;
      const f = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() };
      if (!best || f.acc <= best.acc) { best = f; onBetter(f); }
      if (f.acc <= GOOD_M) finish();
    }, (e) => { error = e.code === e.PERMISSION_DENIED ? "denied" : "error"; if (error === "denied") finish(); },
    { enableHighAccuracy: true, maximumAge: 0, timeout: TAKE_MS });
  });
}

/**
 * Where the person is at the moment of delivery. A reading on opening shows whether GPS works; pressing Save
 * takes a NEW reading and only then sends the form, so the saved point and time are those of the delivery itself.
 */
export default function GpsCapture({ site, secureUrl, what = "receiving" }: { site: Site; secureUrl?: string; what?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const running = useRef(false);
  const [fix, setFix] = useState<Fix | null>(null);
  const [state, setState] = useState<State>("idle");
  const [saving, setSaving] = useState(false);

  const take = useCallback(async () => {
    if (!window.isSecureContext) { setState("insecure"); return; }
    if (!navigator.geolocation) { setState("error"); return; }
    setState("busy");
    const r = await takeFix(setFix);
    // Nothing new: an old position must not stand in for "now".
    flushSync(() => { setFix(r.fix); setState(r.error || "idle"); });
  }, []);

  useEffect(() => { void take(); }, [take]);

  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form) return;
    let sending = false, alive = true;
    const onSubmit = async (e: SubmitEvent) => {
      if (e.target !== form || sending || !window.isSecureContext || !navigator.geolocation) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (running.current) return;
      running.current = true;
      const button = e.submitter;
      flushSync(() => setSaving(true));
      await take();
      running.current = false;
      if (!alive) return;
      flushSync(() => setSaving(false));
      sending = true;
      // Checks the form again: if the new position is away from the site, the reason is now required.
      try { form.requestSubmit(button); } finally { sending = false; }
    };
    // On window, capturing: runs before React sends the form.
    window.addEventListener("submit", onSubmit, true);
    return () => { alive = false; window.removeEventListener("submit", onSubmit, true); };
  }, [take]);

  const dist = fix && site.lat != null && site.lng != null ? distanceM(fix, { lat: site.lat, lng: site.lng }) : null;
  const away = dist != null && Math.round(dist) - fix!.acc > site.radius;
  const rough = !!fix && fix.acc > ROUGH_M;

  return (
    <div ref={root} className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-900/8 sm:col-span-3" data-testid="gps">
      <input type="hidden" name="gps_lat" value={fix?.lat ?? ""} />
      <input type="hidden" name="gps_lng" value={fix?.lng ?? ""} />
      <input type="hidden" name="gps_acc" value={fix?.acc ?? ""} />
      <input type="hidden" name="gps_at" value={fix ? new Date(fix.at).toISOString() : ""} />
      <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
        <MapPin className="size-4 text-slate-500" aria-hidden />
        <span className="font-medium text-slate-800">Your location now</span>
        {state === "busy" && <span className="flex items-center gap-1 text-slate-600"><LoaderCircle className="size-4 animate-spin" aria-hidden />{saving ? "Taking your exact position, then saving…" : "Getting your exact position…"}</span>}
        {fix && away && <span className="flex items-center gap-1 font-medium text-amber-800"><TriangleAlert className="size-4" aria-hidden />You are {fmt(dist!)} from {site.name} (allowed {site.radius} m).</span>}
        {fix && !away && rough && state !== "busy" && <span className="font-medium text-amber-800">Approximate only (±{fmt(fix.acc)}): the exact place is not confirmed.</span>}
        {fix && !away && !rough && dist != null && <span className="font-medium text-emerald-700">✓ On site: {fmt(dist)} from {site.name}</span>}
        {fix && !rough && dist == null && <span className="text-slate-700">Position recorded. {site.name} has no map pin yet, so the distance is not checked.</span>}
        {state === "denied" && <span className="text-amber-800">Location is blocked for this site in the browser. Allow it in the browser&apos;s site settings, then try again. You can still save without it; it will show as “No GPS position”.</span>}
        {state === "error" && <span className="text-amber-800">Could not get a GPS position. Go outside or near a window and try again, or save without it.</span>}
        {state === "insecure" && (
          <span className="text-amber-800">Phones share GPS only on the secure address.{secureUrl ? <> Open <a className="link" href={secureUrl}>{secureUrl}</a> for the location check.</> : ""} You can still save; it will show as “No GPS position”.</span>
        )}
        {state !== "busy" && state !== "insecure" && <button type="button" className="btn btn-sm ml-auto" onClick={() => void take()}><LocateFixed className="size-4" aria-hidden />{fix ? "Check again" : "Get my location"}</button>}
      </div>
      {fix && (
        <p className="mt-1.5 text-xs text-slate-600">
          <a className="link tabular-nums" href={`https://maps.google.com/?q=${fix.lat},${fix.lng}`} target="_blank" rel="noreferrer">{fix.lat.toFixed(6)}, {fix.lng.toFixed(6)}</a>
          {" "}· exact to ±{fmt(fix.acc)} · read at {new Date(fix.at).toLocaleTimeString("en-GB", { timeZone: "Asia/Dubai" })}. A new reading is taken when you press save.
        </p>
      )}
      {rough && state !== "busy" && <p className="mt-1 text-xs text-slate-600">Use a phone, not a computer. Turn on GPS and “Precise location” for the browser, and stand outside or near a window.</p>}
      {away && (
        <div className="mt-2">
          <label className="label" htmlFor="gps_reason">Why are you {what} away from the site? *</label>
          <input id="gps_reason" name="gps_reason" className="input" required placeholder="e.g. goods left at the main yard" />
        </div>
      )}
    </div>
  );
}
