import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { UPLOAD_DIR, afterCommit, all, one, run, val } from "./db";
import { now } from "./time";
import { htmlToPdf } from "./pdf";
import { EMAIL_CSS } from "./emailcss";
import { queueWhatsApp, waPhones } from "./whatsapp";
import { pushFromEmail, queuePush } from "./push";

/**
 * An attachment: a PDF made from HTML when the email is sent, or (with `upload`) a file already saved in the uploads
 * folder, such as a supplier's proforma invoice, sent as it is.
 */
export type PdfFile = { filename: string; html: string; landscape?: boolean; footer?: string; upload?: string };

const UPLOAD_TYPES: Record<string, string> = { ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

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

export async function sendMail(cid: number | null, to: Recipient, subject: string, html: string, by?: Sender | null, files: PdfFile[] = []): Promise<"sent" | "off" | "skipped"> {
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
    "INSERT INTO mr_mail_log (company_id, to_addr, intended_to, subject, html, status, created_at, from_name, reply_to, attachments) VALUES (?,?,?,?,?,?,?,?,?,?)",
    cid, addr, to.email, subj, body, skip ? "skipped" : enabled ? "queued" : "off", now(), f.name, f.replyTo ?? null, files.length ? JSON.stringify(files) : null,
  )).id;
  if (skip) return "skipped";
  if (!enabled) return "off";
  // Fire and forget: the outcome is written to the log.
  afterCommit(() => deliver(logId));
  return "sent";
}

/** Network trouble worth another try (not a wrong password or an address the server refused). */
function transient(e: any): boolean {
  const code = String(e?.code || "");
  if (["EAUTH", "EENVELOPE", "EMESSAGE"].includes(code)) return false;
  if (Number(e?.responseCode) >= 500) return false;
  return true;
}
const RETRY_WAIT = [10_000, 30_000, 120_000];

/** Sends a logged email (PDFs are made from the stored HTML), retrying when the connection drops. */
async function deliver(logId: number): Promise<void> {
  const m = await one<any>("SELECT * FROM mr_mail_log WHERE id=?", logId);
  if (!m) return;
  const files: PdfFile[] = m.attachments ? JSON.parse(m.attachments) : [];
  const attachments: any[] = [];
  const missing: string[] = [];
  try {
    for (const file of files) {
      if (file.upload) {
        // Only a plain file name in the uploads folder (never a path from elsewhere on the server).
        const p = /^[\w.-]+$/.test(file.upload) ? path.join(UPLOAD_DIR, file.upload) : "";
        if (p && fs.existsSync(p)) attachments.push({ filename: file.filename, content: fs.readFileSync(p), contentType: UPLOAD_TYPES[path.extname(p).toLowerCase()] || "application/octet-stream" });
        else missing.push(file.filename);
        continue;
      }
      const pdf = await htmlToPdf(file.html, file.filename, { landscape: file.landscape, footer: file.footer });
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
    try {
      const t = await getTransport();
      await t.sendMail({ from: `"${fromName}" <${box}>`, replyTo: m.reply_to || undefined, to: m.to_addr, subject: m.subject, html: m.html, text: htmlToText(m.html), headers: AUTO_HEADERS, attachDataUrls: true, attachments });
      const notes = [missing.length ? `Sent without ${missing.join(", ")} (no Chrome/Edge found to make the PDF)` : "", attempt ? `sent on try ${attempt + 1}` : ""].filter(Boolean);
      await run("UPDATE mr_mail_log SET status='sent', error=? WHERE id=?", notes.join(" · ") || null, logId);
      return;
    } catch (e: any) {
      const err = String(e?.message || e);
      if (attempt < RETRY_WAIT.length && transient(e)) {
        console.error(`[mail] try ${attempt + 1} failed for "${m.subject}" to ${m.to_addr}: ${err}; trying again`);
        await run("UPDATE mr_mail_log SET status='queued', error=? WHERE id=?", `Try ${attempt + 1} failed (${err}); trying again`, logId);
        transport = null; // a dropped connection can leave the pool broken
        await new Promise((r) => setTimeout(r, RETRY_WAIT[attempt]));
        continue;
      }
      console.error(`[mail] failed to send "${m.subject}" to ${m.to_addr}: ${err}`);
      await run("UPDATE mr_mail_log SET status='failed', error=? WHERE id=?", attempt ? `${err} (after ${attempt + 1} tries)` : err, logId);
      return;
    }
  }
}

/** Outbox "Send again" for an email that failed. */
export async function resendMail(logId: number, cid: number): Promise<{ ok: boolean; message: string }> {
  const m = await one<any>("SELECT * FROM mr_mail_log WHERE id=? AND (company_id=? OR company_id IS NULL)", logId, cid);
  if (!m) return { ok: false, message: "Email not found." };
  if (m.status !== "failed") return { ok: false, message: "Only a failed email can be sent again." };
  const off = await emailOffReason();
  if (off) return { ok: false, message: `Email is off: ${off}.` };
  await run("UPDATE mr_mail_log SET status='queued', error=NULL WHERE id=?", logId);
  afterCommit(() => deliver(logId));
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
    (await sendMail(cid, p, subject, html, opts.by, opts.files) === "skipped" ? demo : sentTo).push(p);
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

export async function outbox(limit = 200) {
  return await all<any>("SELECT * FROM mr_mail_log ORDER BY id DESC LIMIT ?", limit);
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
