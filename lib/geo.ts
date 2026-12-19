// GPS check for receiving and issuing: where was the phone, and how far from the site's pin?
// The phone's position comes from the browser (navigator.geolocation), which only works on a secure (https) address.

import { fmtDateTime, now } from "./time";

/** Readings rougher than this (metres) come from Wi-Fi or the network, not GPS: they cannot confirm the place. */
export const ROUGH_M = 100;

export type GpsIn = { lat?: unknown; lng?: unknown; accuracy?: unknown; at?: unknown; reason?: unknown };
export type GpsCheck = {
  lat: number | null; lng: number | null; accuracy: number | null; at: string | null;
  distance: number | null;
  /** approx (reading too rough to confirm the place) · on_site · away (outside the radius, reason given) · no_pin (site has no map location) · none (phone gave no position) */
  check: "approx" | "on_site" | "away" | "no_pin" | "none";
  reason: string | null;
};

/** Metres between two points (haversine). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const validLatLng = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

/** Checks a position against a site. Outside the radius (allowing for the phone's accuracy) needs a reason; `fail` is called if it is missing. */
export function checkGps(site: { lat?: number | null; lng?: number | null; radius_m?: number | null; name: string }, g: GpsIn, fail: (m: string) => never): GpsCheck {
  const str = (v: unknown) => String(v ?? "").trim();
  const lat = Number(str(g.lat)), lng = Number(str(g.lng));
  const reason = str(g.reason) || null;
  if (!str(g.lat) || !str(g.lng) || !validLatLng(lat, lng)) return { lat: null, lng: null, accuracy: null, at: null, distance: null, check: "none", reason };
  const accuracy = Number(str(g.accuracy)) || null;
  const t = Date.parse(str(g.at));
  const at = Number.isFinite(t) ? now(new Date(t)) : null; // Dubai time, like every other date
  if (site.lat == null || site.lng == null) return { lat, lng, accuracy, at, distance: null, check: "no_pin", reason };
  const distance = Math.round(distanceM(lat, lng, site.lat, site.lng));
  const radius = Number(site.radius_m) || 300;
  // A phone that says ±80 m and reads 350 m away could really be at 270 m: give it the benefit of the doubt.
  const away = distance - (accuracy || 0) > radius;
  if (away && !reason) fail(`Your phone is ${fmtDistance(distance)} from ${site.name} (allowed ${radius} m). Say why, or do this at the site.`);
  return { lat, lng, accuracy, at, distance, check: away ? "away" : (accuracy || 0) > ROUGH_M ? "approx" : "on_site", reason: away ? reason : null };
}

export function fmtDistance(m: number | null | undefined): string {
  if (m == null) return "";
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

/** One-line text for logs and prints. */
export function gpsText(row: { gps_check?: string | null; gps_distance_m?: number | null; gps_accuracy?: number | null; gps_reason?: string | null }): string {
  switch (row.gps_check) {
    case "on_site": return `On site (${fmtDistance(row.gps_distance_m)} from the pin${row.gps_accuracy ? `, ±${Math.round(row.gps_accuracy)} m` : ""})`;
    case "away": return `${fmtDistance(row.gps_distance_m)} from the site — ${row.gps_reason || "no reason"}`;
    case "approx": return `Approximate only (±${fmtDistance(row.gps_accuracy)}) — place not confirmed`;
    case "no_pin": return (row.gps_accuracy || 0) > ROUGH_M ? `Approximate only (±${fmtDistance(row.gps_accuracy)}); site has no map pin`
      : `Position recorded${row.gps_accuracy ? ` (±${Math.round(row.gps_accuracy)} m)` : ""}; site has no map pin`;
    case "none": return "No GPS position";
    default: return "";
  }
}

/** "25.060512, 55.200321 at 19 Dec 2026 12:04": the exact point and when it was read. */
export function gpsPoint(row: { gps_lat?: number | null; gps_lng?: number | null; gps_at?: string | null }): string {
  if (row.gps_lat == null || row.gps_lng == null) return "";
  const at = row.gps_at?.includes("T") ? now(new Date(row.gps_at)) : row.gps_at; // first records were saved in UTC
  return `${Number(row.gps_lat).toFixed(6)}, ${Number(row.gps_lng).toFixed(6)}${at ? ` at ${fmtDateTime(at)}` : ""}`;
}

export const mapLink = (lat?: number | null, lng?: number | null) => (lat != null && lng != null ? `https://maps.google.com/?q=${lat},${lng}` : "");
