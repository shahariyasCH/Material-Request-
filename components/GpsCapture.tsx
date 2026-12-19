"use client";
import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, LocateFixed, MapPin, TriangleAlert } from "lucide-react";

type Fix = { lat: number; lng: number; acc: number; at: string };
type Site = { name: string; lat: number | null; lng: number | null; radius: number };

function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
const fmt = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/** Asks the phone for its GPS position, shows how far it is from the site, and puts it in hidden form fields. */
export default function GpsCapture({ site, secureUrl, what = "receiving" }: { site: Site; secureUrl?: string; what?: string }) {
  const [fix, setFix] = useState<Fix | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "denied" | "error" | "insecure">("idle");
  const [err, setErr] = useState("");

  const locate = useCallback(() => {
    if (!window.isSecureContext) { setState("insecure"); return; }
    if (!navigator.geolocation) { setState("error"); setErr("This browser cannot share its location."); return; }
    setState("busy");
    navigator.geolocation.getCurrentPosition(
      (p) => { setFix({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: new Date(p.timestamp).toISOString() }); setState("idle"); },
      (e) => { setState(e.code === e.PERMISSION_DENIED ? "denied" : "error"); setErr(e.message); },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
    );
  }, []);
  useEffect(() => { locate(); }, [locate]);

  const dist = fix && site.lat != null && site.lng != null ? distanceM(fix, { lat: site.lat, lng: site.lng }) : null;
  const away = dist != null && dist - Math.min(fix!.acc, 200) > site.radius;

  return (
    <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-900/8 sm:col-span-3" data-testid="gps">
      <input type="hidden" name="gps_lat" value={fix?.lat ?? ""} />
      <input type="hidden" name="gps_lng" value={fix?.lng ?? ""} />
      <input type="hidden" name="gps_acc" value={fix?.acc ?? ""} />
      <input type="hidden" name="gps_at" value={fix?.at ?? ""} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <MapPin className="size-4 text-slate-500" aria-hidden />
        <span className="font-medium text-slate-800">Location check</span>
        {state === "busy" && <span className="flex items-center gap-1 text-slate-600"><LoaderCircle className="size-4 animate-spin" aria-hidden />Getting your GPS position…</span>}
        {fix && dist == null && <span className="text-slate-700">Position recorded (±{Math.round(fix.acc)} m). {site.name} has no map pin yet, so the distance is not checked.</span>}
        {fix && dist != null && !away && <span className="font-medium text-emerald-700">✓ On site: {fmt(dist)} from {site.name} (±{Math.round(fix.acc)} m)</span>}
        {fix && away && <span className="flex items-center gap-1 font-medium text-amber-800"><TriangleAlert className="size-4" aria-hidden />You are {fmt(dist!)} from {site.name} (allowed {site.radius} m).</span>}
        {state === "denied" && <span className="text-amber-800">Location is blocked for this site in the browser. Allow it in the browser&apos;s site settings, then try again. You can still save without it; it will show as “No GPS position”.</span>}
        {state === "error" && <span className="text-amber-800">Could not get a GPS position ({err}). Go outside or near a window and try again, or save without it.</span>}
        {state === "insecure" && (
          <span className="text-amber-800">Phones share GPS only on the secure address.{secureUrl ? <> Open <a className="link" href={secureUrl}>{secureUrl}</a> for the location check.</> : ""} You can still save; it will show as “No GPS position”.</span>
        )}
        {state !== "busy" && state !== "insecure" && <button type="button" className="btn btn-sm ml-auto" onClick={locate}><LocateFixed className="size-4" aria-hidden />{fix ? "Check again" : "Get my location"}</button>}
      </div>
      {away && (
        <div className="mt-2">
          <label className="label" htmlFor="gps_reason">Why are you {what} away from the site? *</label>
          <input id="gps_reason" name="gps_reason" className="input" required placeholder="e.g. goods left at the main yard; GPS weak inside the basement" />
        </div>
      )}
    </div>
  );
}
