"use client";
import { useState } from "react";
import { LocateFixed } from "lucide-react";

/** Map location of a site in Settings: type or paste coordinates, or stand at the site and press "Use my location". */
export default function SitePin({ lat, lng, radius, label }: { lat: number | null; lng: number | null; radius: number; label: string }) {
  const [la, setLa] = useState(lat != null ? String(lat) : "");
  const [ln, setLn] = useState(lng != null ? String(lng) : "");
  const [msg, setMsg] = useState("");
  const here = () => {
    if (!window.isSecureContext || !navigator.geolocation) { setMsg("Needs the secure (https) address."); return; }
    setMsg("Getting your position…");
    navigator.geolocation.getCurrentPosition(
      (p) => { setLa(p.coords.latitude.toFixed(6)); setLn(p.coords.longitude.toFixed(6)); setMsg(`Set from this device (±${Math.round(p.coords.accuracy)} m). Press Save.`); },
      (e) => setMsg(e.message), { enableHighAccuracy: true, timeout: 20000 });
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-xs font-medium text-slate-500">Map pin</span>
      <input name="lat" value={la} onChange={(e) => setLa(e.target.value)} placeholder="Latitude, or paste “25.06, 55.20”" className="input w-full sm:w-56" aria-label={`Latitude for ${label}`} />
      <input name="lng" value={ln} onChange={(e) => setLn(e.target.value)} placeholder="Longitude" className="input w-32 max-sm:flex-1" aria-label={`Longitude for ${label}`} />
      <label className="flex items-center gap-1 text-xs text-slate-600">within<input name="radius_m" type="number" min="30" max="5000" defaultValue={radius} className="input w-20" aria-label={`Allowed distance in metres for ${label}`} />m</label>
      <button type="button" className="btn btn-sm max-sm:w-full" onClick={here}><LocateFixed className="size-4" aria-hidden />Use my location</button>
      {la && ln && <a className="link text-xs" href={`https://maps.google.com/?q=${la},${ln}`} target="_blank" rel="noreferrer">Open in Maps</a>}
      {msg && <span className="text-xs text-slate-500">{msg}</span>}
    </div>
  );
}
