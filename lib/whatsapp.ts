// WhatsApp beside the emails, free (no message templates): every email the app sends to a user also goes by WhatsApp,
// when the user's phone has the "on WhatsApp" tick on the Users page. Same steps, same people, same one-click links.
//   Approvals: the message has Approve and Reject buttons. Tapping one answers the app (lib/wa-bot.ts): Approve decides
//              straight away, Reject asks for the reason. The buttons only work for the person they were sent to.
//   Updates:   the message has an Open button to the page in the app.
//
// Meta's rule for free messages: they only reach someone who wrote to the business number in the last 24 hours. The
// reply listener (lib/wa-bot.ts) records when each person last wrote; a message to someone whose 24 hours have run out
// is not sent (logged as "Waiting for hi"). Sending "hi" gives them everything waiting for them, with buttons.
//
// Meta's WhatsApp Cloud API. The token, phone number ID, verify token and app secret come from the server's
// environment (set in hPanel), never from the code or the database.
import { afterCommit, all, one, run } from "./db";
import { now } from "./time";

const API = () => (process.env.WHATSAPP_BASE_URL || "https://graph.facebook.com/v25.0").replace(/\/$/, "");
/** The business number +971 56 508 2783 (its Phone Number ID in Meta); WHATSAPP_PHONE_NUMBER_ID overrides it. */
export const WA_PHONE_ID = () => process.env.WHATSAPP_PHONE_NUMBER_ID || "1547017751819506";
export const waReady = () => !!process.env.WHATSAPP_TOKEN;
/** The reply listener is set up (Meta sends incoming messages to /api/whatsapp/webhook). */
export const listenerReady = () => !!(process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_APP_SECRET);
/** Free messages may be sent up to 24 hours after the person last wrote; a little margin for clocks. */
export const WINDOW_MS = 24 * 3600_000 - 10 * 60_000;

export type WaSettings = { enabled: boolean; updated_at?: string };

export async function waSettings(): Promise<WaSettings> {
  const r = await one<any>("SELECT * FROM app_wa_settings WHERE id=1");
  return { enabled: r ? !!r.enabled : true, updated_at: r?.updated_at };
}

export async function saveWaSettings(userId: number, input: { enabled: boolean }) {
  await run(`INSERT INTO app_wa_settings (id, enabled, updated_by, updated_at) VALUES (1,?,?,?)
    ON DUPLICATE KEY UPDATE enabled=VALUES(enabled), updated_by=VALUES(updated_by), updated_at=VALUES(updated_at)`, input.enabled ? 1 : 0, userId, now());
}

export async function waOffReason(): Promise<string | null> {
  if (!waReady()) return "WHATSAPP_TOKEN is not set on the server";
  if (!(await waSettings()).enabled) return "switched off in Settings → WhatsApp";
  return null;
}

/** Digits only, with the country code (+971 50 123 4567 → 971501234567). Users' phones are saved as +971…. */
export const waNumber = (phone: unknown) => String(phone ?? "").replace(/\D/g, "");

/** Has this number written to the business number in the last 24 hours? (Always yes while the listener is not set up.) */
export async function windowOpen(phone: string): Promise<boolean> {
  if (!listenerReady()) return true;
  const c = await one<any>("SELECT last_in_ms FROM mr_wa_contacts WHERE phone=?", phone);
  return !!c && Date.now() - Number(c.last_in_ms) < WINDOW_MS;
}

export type WaLinks = { open?: string; approve?: string; reject?: string };

/** The app links in an email: its Approve and Reject buttons, and the first other link into the app (Open). */
export function linksFrom(html: string, appUrl: string): WaLinks {
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&")).filter((h) => h.startsWith(`${appUrl}/`));
  const decide = (a: string) => hrefs.find((h) => new RegExp(`[?&]a=${a}(&|$)`).test(h));
  return { approve: decide("approve"), reject: decide("reject"), open: hrefs.find((h) => !/[?&]a=(approve|reject)(&|$)/.test(h)) };
}

/** "request" or "po" and the one-click token, from an email approval link (/email/request?t=…). */
export function decisionOf(link: string | undefined): { kind: "request" | "po"; token: string } | null {
  const m = link && /\/email\/(request|po)\?(?:.*&)?t=([A-Za-z0-9_-]+)/.exec(link);
  return m ? { kind: m[1] as "request" | "po", token: m[2] } : null;
}

/** A short plain summary of the email for the message body: the first lines after "Dear …", no links. */
export function summaryOf(text: string, max = 600): string {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^dear\b/i.test(l) && !/https?:\/\//.test(l));
  const out: string[] = [];
  for (const l of lines) { if ((out.join("\n") + l).length > max) break; out.push(l); }
  return out.join("\n");
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Approve / Reject buttons for one approval. The ids carry the one-click token; the listener checks it is that person's. */
export function approvalMessage(to: string, title: string, summary: string, d: { kind: "request" | "po"; token: string }, open?: string) {
  const text = [`*${clip(title, 200)}*`, summary, "Approve = everything in full. To approve less, open the app.", open && `Open: ${open}`].filter(Boolean).join("\n\n");
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive",
    interactive: {
      type: "button", body: { text: clip(text, 1024) },
      action: { buttons: [
        { type: "reply", reply: { id: `ap:${d.kind}:${d.token}`, title: "Approve" } },
        { type: "reply", reply: { id: `rj:${d.kind}:${d.token}`, title: "Reject" } },
      ] },
    },
  };
}

/** A message with one Open button to a page of the app (or plain text when there is no link). */
export function openMessage(to: string, text: string, url?: string, label = "Open") {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  if (!url) return { ...base, type: "text", text: { preview_url: false, body: clip(text, 4096) } };
  return { ...base, type: "interactive", interactive: { type: "cta_url", body: { text: clip(text, 1024) }, action: { name: "cta_url", parameters: { display_text: label, url } } } };
}

/** The free message for one email: Approve / Reject buttons for an approval, else an Open button. */
export function waMessage(to: string, subject: string, links: WaLinks, appUrl: string, text = ""): { kind: string; body: any } {
  const summary = summaryOf(text);
  const d = decisionOf(links.approve);
  if (d && links.reject) return { kind: "approval", body: approvalMessage(to, subject, summary, d, links.open) };
  return { kind: "update", body: openMessage(to, [`*${clip(subject, 200)}*`, summary].filter(Boolean).join("\n\n"), links.open || links.approve || `${appUrl}/home`) };
}

// Messages go out in the background, so a slow WhatsApp never slows a step down. Tests wait with waIdle().
const pending = new Set<Promise<void>>();
export async function waIdle() { await Promise.all([...pending]); }

export async function post(body: unknown): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${API()}/${WA_PHONE_ID()}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = j?.error || {};
      const why = e.error_user_msg || e.message || `HTTP ${res.status}`;
      const hint = res.status === 401 || e.code === 190 ? " (the access token is wrong or has expired: set a new WHATSAPP_TOKEN)"
        : e.code === 131047 ? " (more than 24 hours since they last wrote: they get it when they send hi)"
        : e.code === 131030 ? " (this number is not on the test list of the WhatsApp app)" : "";
      return { ok: false, error: `${why}${e.code ? ` [${e.code}]` : ""}${hint}` };
    }
    return { ok: true, id: String(j?.messages?.[0]?.id || "") };
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err) };
  }
}

/** Sends one message now and logs it (the listener's replies, and the Settings test). */
export async function sendLogged(cid: number | null, userId: number | null, to: string, subject: string, kind: string, body: unknown) {
  const id = (await run("INSERT INTO mr_wa_log (company_id, user_id, to_phone, subject, kind, status, created_at) VALUES (?,?,?,?,?,?,?)", cid, userId, to, clip(subject, 500), kind, "queued", now())).id;
  const r = await post(body);
  if (r.ok) await run("UPDATE mr_wa_log SET status='sent', wa_id=? WHERE id=?", r.id, id);
  else {
    console.error(`[whatsapp] to ${to} failed: ${r.error}`);
    await run("UPDATE mr_wa_log SET status='failed', error=? WHERE id=?", r.error, id);
  }
  return r;
}

export type WaQueued = "queued" | "off" | "waiting";

/**
 * Queues the WhatsApp copy of one email for one user, logged in every case (Settings → WhatsApp shows the latest).
 * "off": WhatsApp not set up or switched off. "waiting": their 24 hours ran out; they get it when they send hi.
 */
export async function queueWhatsApp(cid: number | null, user: { id: number; phone: string }, subject: string, html: string, appUrl: string, text = ""): Promise<WaQueued> {
  const to = waNumber(user.phone);
  if (to.length < 8) return "off";
  const off = await waOffReason();
  const msg = waMessage(to, subject, linksFrom(html, appUrl), appUrl, text);
  const status = off ? "off" : await windowOpen(to) ? "queued" : "waiting";
  const note = off || (status === "waiting" ? "Not sent: more than 24 hours since they last wrote to the WhatsApp number. They get it when they send hi." : null);
  const id = (await run("INSERT INTO mr_wa_log (company_id, user_id, to_phone, subject, kind, status, error, created_at) VALUES (?,?,?,?,?,?,?,?)",
    cid, user.id, to, clip(subject, 500), msg.kind, status, note, now())).id;
  if (status !== "queued") return status as WaQueued;
  afterCommit(() => {
    const p = post(msg.body).then(async (r) => {
      if (r.ok) await run("UPDATE mr_wa_log SET status='sent', wa_id=? WHERE id=?", r.id, id);
      else {
        console.error(`[whatsapp] to ${to} failed: ${r.error}`);
        await run("UPDATE mr_wa_log SET status='failed', error=? WHERE id=?", r.error, id);
      }
    }).catch((e) => console.error("[whatsapp]", e)).finally(() => pending.delete(p));
    pending.add(p);
  });
  return "queued";
}

/** The users among these with a WhatsApp phone (the Users page tick). */
export async function waPhones(ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await all<any>(`SELECT id, phone FROM users WHERE active=1 AND phone_whatsapp=1 AND phone IS NOT NULL AND id IN (${ids.map(() => "?").join(",")})`, ...ids);
  return new Map(rows.map((r) => [Number(r.id), String(r.phone)]));
}

/** Settings → WhatsApp "Send test": a free message to the admin's own phone (arrives if they wrote in the last 24 hours). */
export async function sendTestWhatsApp(cid: number, user: { id: number; phone?: string | null }, appUrl: string): Promise<{ ok: boolean; message: string }> {
  if (!waReady()) return { ok: false, message: "WhatsApp is not set up: add WHATSAPP_TOKEN in hPanel (Node.js → Environment variables), then restart." };
  const to = waNumber(user.phone);
  if (to.length < 8) return { ok: false, message: "Add your own phone number on the Users page first (with the WhatsApp tick)." };
  const r = await sendLogged(cid, user.id, to, "Test message", "test", openMessage(to, "*Procurement test*\n\nWhatsApp from Procurement is working.", `${appUrl}/home`));
  return r.ok
    ? { ok: true, message: `Test sent to +${to}. If it does not arrive, send "hi" to the business number first (free messages need a message from you in the last 24 hours), then try again.` }
    : { ok: false, message: `WhatsApp refused it: ${r.error}` };
}

export async function waLog(limit = 25) {
  return await all<any>(`SELECT w.*, u.name user_name FROM mr_wa_log w LEFT JOIN users u ON u.id=w.user_id ORDER BY w.id DESC LIMIT ${Math.max(1, Math.min(200, limit))}`);
}
