/**
 * Phone notifications for the installed app (Web Push). Free and unlimited: no WhatsApp, no template, no 24-hour rule.
 * Each person turns them on once per phone (Turn on notifications); every email the app sends them then also pops up
 * on that phone, and a tap opens the page in the app.
 *
 * The app signs its messages with its own key pair (VAPID). It is made once and kept in the database, so nothing has to
 * be set in hPanel; VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY override it.
 */
import crypto from "node:crypto";
import webpush from "web-push";
import { afterCommit, all, one, run } from "./db";
import { now } from "./time";

export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } };
export type PushMsg = { title: string; body?: string; url?: string; tag?: string };

let cached: { publicKey: string; privateKey: string } | null = null;

/** The app's signing keys: from the environment, else from the database, made the first time. */
export async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  if (cached) return cached;
  let row = await one<any>("SELECT public_key, private_key FROM app_push_keys WHERE id=1");
  if (!row) {
    const k = webpush.generateVAPIDKeys();
    await run("INSERT IGNORE INTO app_push_keys (id, public_key, private_key, created_at) VALUES (1,?,?,?)", k.publicKey, k.privateKey, now());
    row = await one<any>("SELECT public_key, private_key FROM app_push_keys WHERE id=1");
  }
  return (cached = { publicKey: row.public_key, privateKey: row.private_key });
}
/** Only the public half goes to the phone. */
export const pushPublicKey = async () => (await vapidKeys()).publicKey;

const hash = (endpoint: string) => crypto.createHash("sha256").update(endpoint).digest("hex");
const b64url = /^[A-Za-z0-9_-]+={0,2}$/;

/** Checks what the phone sent: an https push address and its two keys. */
export function validSub(x: any): PushSub | null {
  const endpoint = typeof x?.endpoint === "string" ? x.endpoint : "";
  const p256dh = x?.keys?.p256dh, auth = x?.keys?.auth;
  if (!/^https:\/\/[^\s]+$/.test(endpoint) || endpoint.length > 2000) return null;
  if (typeof p256dh !== "string" || typeof auth !== "string" || !b64url.test(p256dh) || !b64url.test(auth) || p256dh.length > 150 || auth.length > 60) return null;
  return { endpoint, keys: { p256dh, auth } };
}

/** Saves this phone for this person (a phone moves to whoever turned it on last). */
export async function saveSub(userId: number, sub: PushSub, device = ""): Promise<void> {
  await run(
    `INSERT INTO mr_push_subs (user_id, endpoint, ep_hash, p256dh, auth, device, created_at, fails) VALUES (?,?,?,?,?,?,?,0)
     ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), p256dh=VALUES(p256dh), auth=VALUES(auth), device=VALUES(device), fails=0`,
    userId, sub.endpoint, hash(sub.endpoint), sub.keys.p256dh, sub.keys.auth, device.slice(0, 190), now(),
  );
}
export async function removeSub(userId: number, endpoint: string): Promise<void> {
  await run("DELETE FROM mr_push_subs WHERE ep_hash=? AND user_id=?", hash(endpoint), userId);
}
export async function pushCount(userId: number): Promise<number> {
  return Number((await one<any>("SELECT COUNT(*) c FROM mr_push_subs WHERE user_id=?", userId))?.c || 0);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Sends to every phone of these people. A phone that is gone (unsubscribed, app removed) is forgotten. Returns phones reached. */
export async function sendPush(userIds: number[], msg: PushMsg): Promise<number> {
  const ids = [...new Set(userIds.filter((x) => x > 0))];
  if (!ids.length) return 0;
  const subs = await all<any>(`SELECT * FROM mr_push_subs WHERE user_id IN (${ids.map(() => "?").join(",")})`, ...ids);
  if (!subs.length) return 0;
  const { publicKey, privateKey } = await vapidKeys();
  const appUrl = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const payload = JSON.stringify({ title: clip(msg.title, 120), body: clip(msg.body || "", 300), url: msg.url || "/home", tag: msg.tag });
  let ok = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
        TTL: 24 * 3600, urgency: "high", timeout: 15_000,
        vapidDetails: { subject: appUrl.startsWith("https://") ? appUrl : "mailto:noreply@example.com", publicKey, privateKey },
      });
      ok++;
      await run("UPDATE mr_push_subs SET last_ok_at=?, fails=0 WHERE id=?", now(), s.id);
    } catch (e: any) {
      const code = Number(e?.statusCode) || 0;
      if (code === 404 || code === 410 || code === 403) await run("DELETE FROM mr_push_subs WHERE id=?", s.id);
      else await run("UPDATE mr_push_subs SET fails=fails+1 WHERE id=?", s.id);
      if (code !== 404 && code !== 410) console.error("[push]", code || "", e?.body || e?.message || e);
    }
  }));
  await run("DELETE FROM mr_push_subs WHERE fails >= 20");
  return ok;
}

// Sent in the background, so a slow push service never slows a step down. Tests wait with pushIdle().
const pending = new Set<Promise<unknown>>();
export async function pushIdle() { await Promise.all([...pending]); }
export function queuePush(userIds: number[], msg: PushMsg): void {
  afterCommit(() => {
    const p = sendPush(userIds, msg).catch((e) => console.error("[push]", e)).finally(() => pending.delete(p));
    pending.add(p);
  });
}

/** From an email: the subject as the title, the first lines as the text, and the page to open (not a one-click approve link). */
export function pushFromEmail(subject: string, html: string, text: string, appUrl: string): PushMsg {
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&")).filter((h) => h.startsWith(`${appUrl}/`));
  const open = hrefs.find((h) => !/\/email\//.test(h) && !/[?&]a=(approve|reject)(&|$)/.test(h));
  const approval = hrefs.some((h) => /[?&]a=approve(&|$)/.test(h));
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^dear\b/i.test(l) && !/https?:\/\//.test(l));
  const url = open ? open.slice(appUrl.length) || "/home" : approval ? "/approvals" : "/home";
  return { title: subject, body: lines.slice(0, 3).join(" "), url, tag: url };
}
