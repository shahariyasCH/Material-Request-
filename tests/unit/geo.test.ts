import "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ROUGH_M, checkGps, distanceM, fmtDistance, gpsPoint, gpsText, mapLink, validLatLng } from "../../lib/geo";
import { MrError, fail } from "../../lib/queries";
import { now } from "../../lib/time";

const site = { lat: 25.0605, lng: 55.2003, radius_m: 300, name: "JVC School Project" };
/** A point `m` metres north of the site pin. */
const north = (m: number) => site.lat + m / 111_195;

test("distanceM: 0 for the same point; known distances", () => {
  assert.equal(distanceM(25, 55, 25, 55), 0);
  // One degree of latitude ≈ 111.2 km on this sphere.
  assert.ok(Math.abs(distanceM(25, 55, 26, 55) - 111_195) < 5);
  // Dubai Mall → Burj Al Arab is about 10.7 km in a straight line.
  const d = distanceM(25.1972, 55.2744, 25.1412, 55.1853);
  assert.ok(d > 10_000 && d < 11_500, String(d));
  assert.equal(Math.round(distanceM(25, 55, 26, 56)), Math.round(distanceM(26, 56, 25, 55)), "symmetric");
  // Antipodes: half the earth's circumference.
  assert.ok(Math.abs(distanceM(0, 0, 0, 180) - Math.PI * 6371000) < 1);
});

test("validLatLng: finite, in range, and not the 0,0 'no fix' point", () => {
  assert.equal(validLatLng(25, 55), true);
  assert.equal(validLatLng(-90, 180), true);
  assert.equal(validLatLng(0, 0), false);
  assert.equal(validLatLng(0, 10), true);
  assert.equal(validLatLng(91, 0), false);
  assert.equal(validLatLng(0, -181), false);
  assert.equal(validLatLng(NaN, 55), false);
  assert.equal(validLatLng(25, Infinity), false);
});

test("checkGps: no position, blank, junk or 0,0 → none (reason kept)", () => {
  const none = { lat: null, lng: null, accuracy: null, at: null, distance: null, check: "none" };
  assert.deepEqual(checkGps(site, {}, fail), { ...none, reason: null });
  assert.deepEqual(checkGps(site, { lat: "", lng: "55" }, fail), { ...none, reason: null });
  assert.deepEqual(checkGps(site, { lat: "abc", lng: "55" }, fail), { ...none, reason: null });
  assert.deepEqual(checkGps(site, { lat: "0", lng: "0", reason: " No signal " }, fail), { ...none, reason: "No signal" });
  assert.deepEqual(checkGps(site, { lat: 95, lng: 55 }, fail).check, "none");
});

test("checkGps: site without a pin → no_pin, position and reason kept", () => {
  const r = checkGps({ name: "Yard", lat: null, lng: null }, { lat: "25.1", lng: "55.2", accuracy: "12", reason: "x" }, fail);
  assert.deepEqual(r, { lat: 25.1, lng: 55.2, accuracy: 12, at: null, distance: null, check: "no_pin", reason: "x" });
});

test("checkGps: inside the radius with a good fix → on_site, reason dropped", () => {
  const r = checkGps(site, { lat: north(120), lng: site.lng, accuracy: 15, reason: "ignored" }, fail);
  assert.equal(r.check, "on_site");
  assert.equal(r.distance, 120);
  assert.equal(r.accuracy, 15);
  assert.equal(r.reason, null);
});

test("checkGps: exactly at the radius is still on site", () => {
  assert.equal(checkGps(site, { lat: north(300), lng: site.lng, accuracy: 5 }, fail).check, "on_site");
});

test("checkGps: inside the radius but a rough fix (> 100 m) → approx", () => {
  assert.equal(ROUGH_M, 100);
  assert.equal(checkGps(site, { lat: north(50), lng: site.lng, accuracy: 150 }, fail).check, "approx");
  assert.equal(checkGps(site, { lat: north(50), lng: site.lng, accuracy: 100 }, fail).check, "on_site", "exactly 100 m is fine");
});

test("checkGps: outside the radius allowing for accuracy; benefit of the doubt", () => {
  // 350 m away at ±80 m could be 270 m: on site.
  assert.equal(checkGps(site, { lat: north(350), lng: site.lng, accuracy: 80 }, fail).check, "on_site");
  // But with a rough fix it is only approximate.
  assert.equal(checkGps(site, { lat: north(350), lng: site.lng, accuracy: 120 }, fail).check, "approx");
});

test("checkGps: away without a reason calls fail with the distance and limit", () => {
  assert.throws(() => checkGps(site, { lat: north(2500), lng: site.lng, accuracy: 10 }, fail),
    (e: unknown) => e instanceof MrError && /2\.5 km from JVC School Project \(allowed 300 m\)/.test((e as Error).message));
  assert.throws(() => checkGps(site, { lat: north(400), lng: site.lng, reason: "   " }, fail), /400 m from/);
});

test("checkGps: away with a reason → away, reason kept", () => {
  const r = checkGps(site, { lat: north(2500), lng: site.lng, accuracy: 10, reason: "Delivered to the yard" }, fail);
  assert.equal(r.check, "away");
  assert.equal(r.distance, 2500);
  assert.equal(r.reason, "Delivered to the yard");
});

test("checkGps: a missing or 0 radius means 300 m", () => {
  const noR = { ...site, radius_m: null };
  assert.equal(checkGps(noR, { lat: north(299), lng: site.lng }, fail).check, "on_site");
  assert.equal(checkGps({ ...site, radius_m: 0 }, { lat: north(301), lng: site.lng, reason: "r" }, fail).check, "away");
  assert.equal(checkGps({ ...site, radius_m: 1000 }, { lat: north(900), lng: site.lng }, fail).check, "on_site");
});

test("checkGps: accuracy 0/blank/junk counts as no accuracy", () => {
  assert.equal(checkGps(site, { lat: north(10), lng: site.lng, accuracy: "" }, fail).accuracy, null);
  assert.equal(checkGps(site, { lat: north(10), lng: site.lng, accuracy: "x" }, fail).accuracy, null);
  assert.equal(checkGps(site, { lat: north(10), lng: site.lng, accuracy: 0 }, fail).accuracy, null);
});

test("checkGps: the reading time is stored as Dubai time; a bad time is null", () => {
  const iso = "2026-12-19T08:04:05.000Z";
  assert.equal(checkGps(site, { lat: north(10), lng: site.lng, at: iso }, fail).at, now(new Date(iso)));
  assert.equal(checkGps(site, { lat: north(10), lng: site.lng, at: iso }, fail).at, "2026-12-19 12:04:05");
  assert.equal(checkGps(site, { lat: north(10), lng: site.lng, at: Date.parse(iso) }, fail).at, null, "a number is not parsed as a time");
  assert.equal(checkGps(site, { lat: north(10), lng: site.lng, at: "garbage" }, fail).at, null);
});

test("checkGps: numbers as strings with spaces are accepted", () => {
  const r = checkGps(site, { lat: ` ${site.lat} `, lng: ` ${site.lng}`, accuracy: " 8 " }, fail);
  assert.equal(r.check, "on_site");
  assert.equal(r.distance, 0);
  assert.equal(r.accuracy, 8);
});

test("fmtDistance: metres under 1 km, km with one decimal above", () => {
  assert.equal(fmtDistance(null), "");
  assert.equal(fmtDistance(undefined), "");
  assert.equal(fmtDistance(0), "0 m");
  assert.equal(fmtDistance(12.6), "13 m");
  assert.equal(fmtDistance(999), "999 m");
  assert.equal(fmtDistance(1000), "1.0 km");
  assert.equal(fmtDistance(2549), "2.5 km");
  assert.equal(fmtDistance(12_345), "12.3 km");
});

test("gpsText: one line per check", () => {
  assert.equal(gpsText({ gps_check: "on_site", gps_distance_m: 42, gps_accuracy: 8.4 }), "On site (42 m from the pin, ±8 m)");
  assert.equal(gpsText({ gps_check: "on_site", gps_distance_m: 42, gps_accuracy: null }), "On site (42 m from the pin)");
  assert.equal(gpsText({ gps_check: "away", gps_distance_m: 2500, gps_reason: "At the yard" }), "2.5 km from the site — At the yard");
  assert.equal(gpsText({ gps_check: "away", gps_distance_m: 400 }), "400 m from the site — no reason");
  assert.equal(gpsText({ gps_check: "approx", gps_accuracy: 1500 }), "Approximate only (±1.5 km) — place not confirmed");
  assert.equal(gpsText({ gps_check: "no_pin", gps_accuracy: 250 }), "Approximate only (±250 m); site has no map pin");
  assert.equal(gpsText({ gps_check: "no_pin", gps_accuracy: 9.6 }), "Position recorded (±10 m); site has no map pin");
  assert.equal(gpsText({ gps_check: "no_pin" }), "Position recorded; site has no map pin");
  assert.equal(gpsText({ gps_check: "none" }), "No GPS position");
  assert.equal(gpsText({ gps_check: null }), "");
  assert.equal(gpsText({}), "");
});

test("gpsPoint: six decimals and the reading time; older UTC records converted to Dubai", () => {
  assert.equal(gpsPoint({ gps_lat: null, gps_lng: 55 }), "");
  assert.equal(gpsPoint({}), "");
  assert.equal(gpsPoint({ gps_lat: 25.0605123, gps_lng: 55.2 }), "25.060512, 55.200000");
  assert.equal(gpsPoint({ gps_lat: 25.0605123, gps_lng: 55.2, gps_at: "2026-12-19 12:04:00" }), "25.060512, 55.200000 at 19 Dec 2026 12:04");
  assert.equal(gpsPoint({ gps_lat: 25.0605123, gps_lng: 55.2, gps_at: "2026-12-19T08:04:00.000Z" }), "25.060512, 55.200000 at 19 Dec 2026 12:04");
});

test("mapLink: Google Maps link, blank without both coordinates (0 is a coordinate)", () => {
  assert.equal(mapLink(25.06, 55.2), "https://maps.google.com/?q=25.06,55.2");
  assert.equal(mapLink(0, 55.2), "https://maps.google.com/?q=0,55.2");
  assert.equal(mapLink(null, 55), "");
  assert.equal(mapLink(25, undefined), "");
  assert.equal(mapLink(), "");
});
