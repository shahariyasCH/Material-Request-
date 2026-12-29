import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { UPLOAD_DIR, afterCommit, all, one, run, val } from "./db";
import { daysAgo, now } from "./time";
import type { LpoDoc } from "./lpo-pdf";
import { filePdf } from "./pdf";
import { EMAIL_CSS } from "./emailcss";
import { queueWhatsApp, waPhones } from "./whatsapp";
import { pushFromEmail, queuePush } from "./push";

/**
 * An attachment: a PDF made from HTML when the email is sent, or (with `upload`) a file already saved in the uploads
 * folder, such as a supplier's proforma invoice, sent as it is.
 */
export type PdfFile = { filename: string; html: string; landscape?: boolean; footer?: string; upload?: string; lpo?: LpoDoc };

export const UPLOAD_TYPES: Record<string, string> = { ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

export const APP_URL = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
const LINK_DAYS = 7;

export type Sender = { name: string; email?: string | null };

/** The mail server login is filled in (.env.local). */
export function smtpReady(): boolean {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}
/** System email settings (app_email_settings): the master switch and the sender name. */
export async function emailSettings(): Promise<{ enabled: boolean; from_name: string; updated_at?: string }> {
  const r = await one<any>("SELECT * FROM app_email_settings WHERE id=1");
  return { enabled: !!r?.enabled, from_name: r?.from_name || "Procurement", updated_at: r?.updated_at };
}
/** Why email is not going out right now, or null when it is on. */
export async function emailOffReason(): Promise<string | null> {
  if (!(await emailSettings()).enabled) return "email is turned off in Settings → Email";
  if (!smtpReady()) return "no mail server is set up in .env.local";
  return null;
}
export async function emailEnabled(): Promise<boolean> {
  return await emailOffReason() === null;
}

/** "Sruthy Suresh via Ain Alreem Properties" <company mailbox>, with replies going to Sruthy. */
async function fromHeader(by?: Sender | null) {
  const box = process.env.SMTP_FROM || process.env.SMTP_USER || "";
  const company = (await emailSettings()).from_name;
  const name = (by?.name ? `${by.name} via ${company}` : company).replace(/["\\\r\n]/g, "");
  return { name, from: `"${name}" <${box}>`, replyTo: by?.email || undefined };
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
export { esc };

type Recipient = { id?: number; name?: string; email: string };

let transport: any = null;
async function getTransport() {
  if (!transport) {
    const nodemailer = (await import("nodemailer")).default;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      // A mail server that hangs is given up on quickly (the defaults wait up to 10 minutes): the email is tried again later.
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      // Two minutes: a server that is slow to say "accepted" has often taken the email already, and trying again would send it twice.
      socketTimeout: 120_000,
      // Greet the mail server as the company domain, not this computer's name (a local name looks like spam).
      name: mailDomain(),
    });
  }
  return transport;
}

/** The company mailbox's domain, e.g. ainalreempro.com. */
function mailDomain(): string {
  return (process.env.SMTP_FROM || process.env.SMTP_USER || "").split("@")[1] || "localhost";
}

/** Plain-text twin of an HTML email. Spam filters distrust HTML-only mail, and some phones show this version. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<span class="mr-lbl"[^>]*>([\s\S]*?)<\/span>/gi, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => `\n${label.replace(/<[^>]+>/g, "").trim()}: ${href.replace(/&amp;/g, "&")}\n`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h\d|li|table)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .split("\n").map((l) => l.trim()).filter((l, i, a) => l || (a[i - 1] ?? "") !== "")
    .join("\n").trim();
}

/** Headers that mark these as automatic notifications (stops auto-replies and helps filters classify them). */
const AUTO_HEADERS = { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" };

/** Does this person hold any Procurement role (in any company)? Used by test mode. */
async function hasMrRole(email: string): Promise<boolean> {
  return Number(await val("SELECT COUNT(*) FROM mr_roles r JOIN users u ON u.id=r.user_id WHERE u.email=?", email)) > 0;
}

/**
 * Send one email. The record is already saved before this is called: a failed email never undoes it.
 * Every message is written to mr_mail_log (the in-app Outbox). If SMTP is not configured, nothing is sent.
 */
/** Made-up addresses (demo users, examples) that no mail server can deliver to: never sent, so nothing bounces. */
export function undeliverable(email: string): boolean {
  return /@([^@]+\.)?(local|test|example|invalid|localhost)$/i.test(email.trim()) || /@example\.(com|org|net)$/i.test(email.trim());
}

export async function sendMail(cid: number | null, to: Recipient, subject: string, html: string, by?: Sender | null, files: PdfFile[] = [], poId?: number): Promise<"sent" | "off" | "skipped"> {
  const testTo = process.env.MR_MAIL_TEST_TO;
  let addr = to.email;
  let subj = subject;
  let body = html;
  if (testTo) {
    subj = `[TEST] ${subject}`;
    body = `<div style="background:#fef3c7;border:1px solid #f59e0b;padding:8px;margin-bottom:12px;font:13px Arial">TEST MODE — meant for ${esc(to.name || "")} &lt;${esc(to.email)}&gt;</div>${html}`;
    if (!await hasMrRole(to.email)) addr = testTo;
  }
  const skip = undeliverable(addr);
  const enabled = await emailEnabled() && !skip;
  const f = await fromHeader(by);
  const logId = (await run(
    "INSERT INTO mr_mail_log (company_id, to_addr, intended_to, subject, html, status, created_at, from_name, reply_to, attachments, po_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    cid, addr, to.email, subj, body, skip ? "skipped" : enabled ? "queued" : "off", now(), f.name, f.replyTo ?? null, files.length ? JSON.stringify(files) : null, poId ?? null,
  )).id;
  if (skip) return "skipped";
  if (!enabled) return "off";
  // Fire and forget: the outcome is written to the log.
  afterCommit(() => inBackground(deliver(logId)));
  return "sent";
}

/** Trouble worth another try: the network, or a server that says "not now". Not a wrong password or a refused address. */
function transient(e: any): boolean {
  const reply = Number(e?.responseCode) || 0;
  if (reply >= 500) return false;
  if (reply >= 400) return true; // "try again later", also when it is about the address (busy or greylisting servers)
  return !["EAUTH", "EENVELOPE", "EMESSAGE"].includes(String(e?.code || ""));
}

/** Every try is counted on the email (mr_mail_log.tries): the first ones here, the rest by the cron job (retryMail). */
const MAX_TRIES = 5;
/** The wait before the quick second try, for a connection that only dropped for a moment. */
export const RETRY_WAIT = [20_000];
/** An email nobody touched for this long is not being sent any more (the app was restarted meanwhile). */
const STALE_MS = 10 * 60_000;
/** After this an email is old news: it is not sent again by itself. */
const GIVE_UP_DAYS = 2;

// A waiting email's note starts with the time of its last try, so another try never starts while one is running.
const TRIED = "Last try at ";
const TOUCHED_SQL = `CASE WHEN error LIKE '${TRIED}%' THEN SUBSTRING(error, ${TRIED.length + 1}, 19) ELSE created_at END`;
const staleBefore = () => now(new Date(Date.now() - STALE_MS));

/** "Send again" is offered for an email that failed, and for one that is still waiting long after its last try. */
export function canResend(m: { status: string; error?: string | null; created_at: string }): boolean {
  const e = String(m.error || "");
  const touched = e.startsWith(TRIED) ? e.slice(TRIED.length, TRIED.length + 19) : m.created_at;
  return m.status === "failed" || (m.status === "queued" && touched < staleBefore());
}

/** Takes the email for one try. Only one can win (the count must still be what it was), so it never goes out twice at once. */
async function claim(logId: number, tries: number): Promise<boolean> {
  return (await run("UPDATE mr_mail_log SET tries=tries+1, error=? WHERE id=? AND status='queued' AND tries=?", `${TRIED}${now()}`, logId, tries)).changes === 1;
}

/** A later email took this LPO to the supplier (or is on its way): "Email LPO to supplier" was pressed again meanwhile. */
async function newerLpoEmail(m: { id: number; po_id?: number | null }): Promise<boolean> {
  return !!m.po_id && !!await val("SELECT 1 FROM mr_mail_log WHERE po_id=? AND id>? AND status IN ('sent','queued') LIMIT 1", m.po_id, m.id);
}
const poCancelled = async (m: { po_id?: number | null }) => !!m.po_id && await val("SELECT status FROM mr_pos WHERE id=?", m.po_id) === "cancelled";

/** The email will not be tried again. An LPO that did not reach the supplier is written on the LPO, and whoever raised it is told. */
async function giveUp(m: any, why: string): Promise<void> {
  console.error(`[mail] failed to send "${m.subject}" to ${m.to_addr}: ${why}`);
  if ((await run("UPDATE mr_mail_log SET status='failed', error=? WHERE id=? AND status='queued'", why, m.id)).changes !== 1 || !m.po_id) return;
  const po = await one<any>("SELECT id, company_id, number, status, created_by FROM mr_pos WHERE id=?", m.po_id);
  if (!po || po.status === "cancelled" || await newerLpoEmail(m)) return; // no false alarm when another email got there
  await run("INSERT INTO mr_history (company_id, entity, entity_id, ref, action, note, created_at) VALUES (?,?,?,?,?,?,?)",
    po.company_id, "po", po.id, po.number, "LPO email did not reach the supplier", `${m.to_addr}: ${why.slice(0, 300)}`, now());
  queuePush([po.created_by], {
    title: `LPO email not delivered: ${po.number}`,
    body: `The email to ${m.to_addr} did not go out. Check the supplier's email address, then send the LPO again.`,
    url: `/pos/${po.id}`, tag: `po-mail-${po.id}`,
  });
}

// Emails being sent in the background. Tests wait with mailIdle().
const pending = new Set<Promise<unknown>>();
export async function mailIdle() { await Promise.all([...pending]); }
function inBackground(work: Promise<unknown>): void {
  const p = work.catch((e) => console.error("[mail]", e)).finally(() => pending.delete(p));
  pending.add(p);
}

/**
 * Sends a logged email (PDFs are made from the stored HTML). `tries`: how often it was tried before; `waits`: the pauses
 * before quick further tries. "waiting": it did not go out now, and the cron job tries again. "taken": someone else has it.
 */
async function deliver(logId: number, tries = 0, waits: number[] = RETRY_WAIT): Promise<"sent" | "failed" | "waiting" | "taken"> {
  if (!await claim(logId, tries)) return "taken";
  const m = (await one<any>("SELECT * FROM mr_mail_log WHERE id=?", logId))!;
  const attachments: any[] = [];
  const missing: string[] = [];
  try {
    const files: PdfFile[] = m.attachments ? JSON.parse(m.attachments) : [];
    for (const file of files) {
      if (file.upload) {
        // Only a plain file name in the uploads folder (never a path from elsewhere on the server).
        const p = /^[\w.-]+$/.test(file.upload) ? path.join(UPLOAD_DIR, file.upload) : "";
        if (p && fs.existsSync(p)) attachments.push({ filename: file.filename, content: fs.readFileSync(p), contentType: UPLOAD_TYPES[path.extname(p).toLowerCase()] || "application/octet-stream" });
        else missing.push(file.filename);
        continue;
      }
      const pdf = await filePdf(file);
      if (pdf) attachments.push({ filename: file.filename, content: pdf, contentType: "application/pdf" });
      else missing.push(file.filename);
    }
  } catch (e: any) {
    missing.push(`PDF (${String(e?.message || e)})`);
  }
  // The sender line as it was when the email was made: "<person> via <company>" from the company mailbox.
  const box = process.env.SMTP_FROM || process.env.SMTP_USER || "";
  const fromName = String(m.from_name || (await emailSettings()).from_name).replace(/["\\\r\n]/g, "");
  for (let attempt = 0; ; attempt++) {
    const n = tries + attempt + 1;
    try {
      const t = await getTransport();
      await t.sendMail({ from: `"${fromName}" <${box}>`, replyTo: m.reply_to || undefined, to: m.to_addr, subject: m.subject, html: m.html, text: htmlToText(m.html), headers: AUTO_HEADERS, attachDataUrls: true, attachments });
    } catch (e: any) {
      const err = String(e?.message || e);
      transport = null; // a dropped connection can leave the pool broken
      if (!transient(e) || n >= MAX_TRIES) {
        await giveUp(m, n > 1 ? `${err} (after ${n} tries)` : err);
        return "failed";
      }
      console.error(`[mail] try ${n} failed for "${m.subject}" to ${m.to_addr}: ${err}; trying again`);
      await run("UPDATE mr_mail_log SET error=? WHERE id=? AND status='queued' AND tries=?", `${TRIED}${now()} failed (${err}); it is tried again automatically`, logId, n);
      if (attempt >= waits.length) return "waiting";
      await new Promise((r) => setTimeout(r, waits[attempt]));
      if (!await claim(logId, n)) return "taken";
      continue;
    }
    // Outside the try above: the email has gone, so trouble while saving this note must not send it again.
    const notes = [missing.length ? `Sent without ${missing.join(", ")} (this server could not make the PDF)` : "", n > 1 ? `sent on try ${n}` : ""].filter(Boolean);
    await run("UPDATE mr_mail_log SET status='sent', error=? WHERE id=?", notes.join(" · ") || null, logId);
    if (m.po_id) await run("UPDATE mr_pos SET supplier_emailed_at=? WHERE id=?", now(), m.po_id);
    return "sent";
  }
}

/**
 * From the cron job (every 15 minutes): emails still waiting (the mail server was not reachable, or the app was restarted
 * while sending) are tried once more: a few per run, five tries in all, never after two days. A refused address is
 * already "failed" and is never tried again.
 */
export async function retryMail(limit = 10, maxMs = 45_000): Promise<string[]> {
  if (await emailOffReason()) return [];
  const out: string[] = [];
  const end = Date.now() + maxMs;
  for (let i = 0; i < limit && Date.now() < end; i++) {
    // One at a time: an email just tried here, or taken by another run, has a new time and is not picked again.
    const m = await one<any>(`SELECT id, tries, created_at, subject, to_addr, error, po_id FROM mr_mail_log WHERE status='queued' AND ${TOUCHED_SQL} < ? ORDER BY tries, id LIMIT 1`, staleBefore());
    if (!m) break;
    let r: string;
    if (await poCancelled(m)) { await giveUp(m, "Not sent: the LPO was cancelled."); r = "not sent, the LPO was cancelled"; }
    else if (await newerLpoEmail(m)) { await giveUp(m, "Not sent: a newer email took this LPO to the supplier."); r = "not sent, a newer email took its place"; }
    else if (m.tries >= MAX_TRIES || m.created_at < daysAgo(GIVE_UP_DAYS)) {
      await giveUp(m, `Not sent after ${m.tries} ${m.tries === 1 ? "try" : "tries"}. ${m.error || "The app was restarted while sending."}`);
      r = "failed";
    } else r = await deliver(m.id, m.tries, []);
    if (r !== "taken") out.push(`“${m.subject}” to ${m.to_addr}: ${r}`);
  }
  return out;
}

/** Once a day (cron job): the text and files of emails sent over 60 days ago are cleared, so the database stays small. The line in the Outbox stays. */
export async function clearOldMail(days = 60): Promise<number> {
  return (await run("UPDATE mr_mail_log SET html='', attachments=NULL WHERE status='sent' AND created_at < ? AND (html<>'' OR attachments IS NOT NULL)", daysAgo(days))).changes;
}

/** Outbox "Send again" for an email that failed (or is stuck). */
export async function resendMail(logId: number, cid: number): Promise<{ ok: boolean; message: string }> {
  const m = await one<any>("SELECT * FROM mr_mail_log WHERE id=? AND (company_id=? OR company_id IS NULL)", logId, cid);
  if (!m) return { ok: false, message: "Email not found." };
  if (!canResend(m)) return { ok: false, message: m.status === "queued" ? "This email is being sent. Check again in a few minutes." : "Only a failed email can be sent again." };
  // The saved email does not say "cancelled", so the supplier could still deliver it.
  if (await poCancelled(m)) return { ok: false, message: "This LPO was cancelled, so it is not sent to the supplier." };
  const off = await emailOffReason();
  if (off) return { ok: false, message: `Email is off: ${off}.` };
  // A failed email starts counting its tries again. Only one tap wins, so a double tap does not send it twice.
  const tries = m.status === "failed" || m.tries >= MAX_TRIES ? 0 : m.tries;
  const mine = (await run("UPDATE mr_mail_log SET status='queued', error=?, tries=? WHERE id=? AND status=? AND tries=? AND error <=> ?", `${TRIED}${now()}`, tries, logId, m.status, m.tries, m.error)).changes === 1;
  if (mine) afterCommit(() => inBackground(deliver(logId, tries)));
  return { ok: true, message: `Sending “${m.subject}” to ${m.to_addr} again. Check the status in a minute.` };
}

export type SendOpts = {
  /** Never email these user ids (e.g. the person who raised a request). */
  skip?: number[];
  /** The person who did the step: shown as "<name> via <company>", replies go to them. */
  by?: Sender | null;
  /** Why nobody was emailed, for the on-screen message, e.g. "no approver with an email is set". */
  nobody?: string;
  /** What this email is, for the on-screen message, e.g. "approval request". */
  what?: string;
  /** PDF attachments (the same for everyone). */
  files?: PdfFile[];
  /** The LPO this email takes to the supplier: if it never gets out, that is written on the LPO. */
  poId?: number;
};

function names(list: Recipient[]): string {
  const n = list.map((p) => p.name || p.email);
  return n.length <= 3 ? n.join(", ") : `${n.slice(0, 3).join(", ")} and ${n.length - 3} more`;
}

/** Send to several people (deduplicated). Returns one line for the page: who was emailed, or why nobody was. */
export async function sendToMany(cid: number, people: Recipient[], subject: string, htmlFor: (p: Recipient) => string | Promise<string>, opts: SendOpts = {}): Promise<string> {
  const seen = new Set<string>();
  const sentTo: Recipient[] = [];
  const demo: Recipient[] = [];
  // The same message by WhatsApp to every user here whose phone has the WhatsApp tick (Users page).
  const phones = await waPhones([...new Set(people.filter((p) => p?.id && !opts.skip?.includes(p.id)).map((p) => p.id!))]);
  const waTo: Recipient[] = [];
  for (const p of people) {
    if (!p?.email || seen.has(p.email.toLowerCase()) || (p.id && opts.skip?.includes(p.id))) continue;
    seen.add(p.email.toLowerCase());
    const html = await htmlFor(p);
    (await sendMail(cid, p, subject, html, opts.by, opts.files, opts.poId) === "skipped" ? demo : sentTo).push(p);
    const phone = p.id ? phones.get(p.id) : undefined;
    if (phone && await queueWhatsApp(cid, { id: p.id!, phone }, subject, html, APP_URL, htmlToText(html)) === "queued") waTo.push(p);
    // And a notification on every phone where this person turned notifications on (free; see lib/push.ts).
    if (p.id) queuePush([p.id], pushFromEmail(subject, html, htmlToText(html), APP_URL));
  }
  const what = opts.what ? `${opts.what} ` : "";
  const demoNote = demo.length ? ` Not sent to ${names(demo)}: not a real email address (saved in the Outbox).` : "";
  const waNote = waTo.length ? ` WhatsApp to ${names(waTo)}.` : "";
  if (!sentTo.length && !demo.length) return `No ${what}email sent: ${opts.nobody || "nobody to email for this step"}.`;
  if (!sentTo.length) return `No ${what}email sent.${demoNote}${waNote}`;
  const off = await emailOffReason();
  if (off) return `Email is off (${off}): ${what}email to ${names(sentTo)} was not sent, only saved in the Outbox.${demoNote}${waNote}`;
  return `Emailed ${what}to ${names(sentTo)}.${demoNote}${waNote}`;
}

/** Send one test email and wait for the real result, so a wrong password shows straight away. */
export async function sendTestMail(cid: number, to: Recipient): Promise<{ ok: boolean; message: string }> {
  const off = await emailOffReason();
  if (off) return { ok: false, message: `Email is off: ${off}.${smtpReady() ? "" : " Fill in SMTP_HOST, SMTP_USER and SMTP_PASS, then restart the app."}` };
  const f = await fromHeader({ name: to.name || to.email, email: to.email });
  const subject = "Procurement: test email";
  const html = layout(subject, `<p>Dear ${esc(to.name || "")},</p><p>Email from Procurement is working. Approval emails will arrive like this one, sent as “${esc(f.name)}”.</p>`);
  const logId = (await run("INSERT INTO mr_mail_log (company_id, to_addr, intended_to, subject, html, status, created_at, from_name, reply_to) VALUES (?,?,?,?,?,?,?,?,?)",
    cid, to.email, to.email, subject, html, "queued", now(), f.name, f.replyTo ?? null)).id;
  try {
    const t = await getTransport();
    await t.sendMail({ from: f.from, replyTo: f.replyTo, to: to.email, subject, html, text: htmlToText(html), headers: AUTO_HEADERS });
    await run("UPDATE mr_mail_log SET status='sent' WHERE id=?", logId);
    return { ok: true, message: `Test email sent to ${to.email}. Check the inbox (and the spam folder).` };
  } catch (e: any) {
    const err = String(e?.message || e);
    console.error(`[mail] test email to ${to.email} failed: ${err}`);
    await run("UPDATE mr_mail_log SET status='failed', error=? WHERE id=?", err, logId);
    return { ok: false, message: `Sending failed: ${err}` };
  }
}

/** Master switch and sender name (system-wide). Only an admin can change them. */
export async function saveEmailSettings(userId: number, enabled: boolean, fromName: string) {
  const name = fromName.trim().slice(0, 80) || "Procurement";
  await run("UPDATE app_email_settings SET enabled=?, from_name=?, updated_by=?, updated_at=? WHERE id=1", enabled ? 1 : 0, name, userId, now());
}

// ---------- one-click links ----------
/** A newer email for the same request/PO replaces the older links. */
export async function replaceLinks(kind: string, entityId: number) {
  await run("UPDATE mr_email_actions SET replaced_at=? WHERE kind=? AND entity_id=? AND used_at IS NULL AND replaced_at IS NULL", now(), kind, entityId);
}
export async function createLink(kind: string, entityId: number, userId: number): Promise<string> {
  const token = crypto.randomBytes(24).toString("base64url");
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const exp = now(new Date(Date.now() + LINK_DAYS * 86400000));
  await run("INSERT INTO mr_email_actions (token_hash, kind, entity_id, user_id, created_at, expires_at) VALUES (?,?,?,?,?,?)", hash, kind, entityId, userId, now(), exp);
  return token;
}
export type LinkCheck = { ok: true; row: any } | { ok: false; reason: string };
export async function checkLink(token: string, kind: string): Promise<LinkCheck> {
  const hash = crypto.createHash("sha256").update(token || "").digest("hex");
  const row = await one<any>("SELECT * FROM mr_email_actions WHERE token_hash=? AND kind=?", hash, kind);
  if (!row) return { ok: false, reason: "This link is not valid." };
  if (row.used_at) return { ok: false, reason: `This link was already used (${row.used_action || "decision made"} on ${row.used_at}). Each link works once.` };
  if (row.replaced_at) return { ok: false, reason: "A newer email was sent for this, so this link was replaced. Use the newest email, or open the app." };
  if (row.expires_at < now()) return { ok: false, reason: "This link expired (links last 7 days). Please decide in the app." };
  return { ok: true, row };
}
export async function markLinkUsed(id: number, action: string) {
  await run("UPDATE mr_email_actions SET used_at=?, used_action=? WHERE id=?", now(), action, id);
}

/** The Outbox list: only what the list shows, not the emails themselves (each can be several MB). */
export async function outbox(limit = 200) {
  return await all<any>("SELECT id, subject, to_addr, intended_to, status, error, created_at FROM mr_mail_log ORDER BY id DESC LIMIT ?", limit);
}

// ---------- shared email layout ----------
/** Hidden on desktop; on a phone it labels a stacked table cell ("Unit: bag"). */
export function lbl(text: string): string {
  return `<span class="mr-lbl" style="display:none;mso-hide:all;color:#6b6880;font-weight:bold">${esc(text)}: </span>`;
}

export function layout(title: string, inner: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting">
<title>${esc(title)}</title><style>${EMAIL_CSS}</style></head>
<body style="margin:0;padding:0;background:#ffffff">
<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;color:#1f2937;max-width:920px;width:100%;margin:0 auto">
  <div class="mr-bar" style="background:#1e3a5f;color:#fff;padding:12px 16px;font-weight:bold;font-size:16px">${esc(title)}</div>
  <div class="mr-body" style="padding:16px;border:1px solid #e5e7eb;border-top:0">${inner}</div>
  <div style="color:#6b7280;font-size:12px;padding:8px 4px">Procurement · this email is an alert only; the record is already saved in the app.</div>
</div></body></html>`;
}
export function button(href: string, label: string, color = "#1e3a5f"): string {
  return `<a class="mr-btn" href="${esc(href)}" style="display:inline-block;background:${color};color:#fff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:bold;margin:4px 6px 4px 0">${esc(label)}</a>`;
}
/** A simple table that turns into labelled rows on a phone. */
export function table(head: string[], rows: (string | number)[][]): string {
  const th = head.map((h) => `<th style="text-align:left;padding:6px 8px;background:#f3f4f6;border:1px solid #e5e7eb;font-size:12px">${esc(h)}</th>`).join("");
  const tr = rows.map((r) => `<tr>${r.map((c, i) => `<td style="padding:6px 8px;border:1px solid #e5e7eb;font-size:13px">${head[i] ? lbl(head[i]) : ""}${c}</td>`).join("")}</tr>`).join("");
  return `<table class="mr-rt" style="border-collapse:collapse;width:100%;margin:8px 0"><tr class="mr-head">${th}</tr>${tr}</table>`;
}
