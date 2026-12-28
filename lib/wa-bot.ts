// The WhatsApp reply listener (app/api/whatsapp/webhook): what Meta sends when someone writes to the business number.
//   - Every message opens that person's free 24 hours (lib/whatsapp.ts sends to them until then).
//   - Approve / Reject buttons: decided as that person, by the same rules and one-click tokens as the email buttons.
//     Reject asks for the reason first; the next message is the reason ("cancel" stops it).
//   - Anything else ("hi"): what is waiting for them, with Approve / Reject buttons for each approval.
//   - Delivery reports update the WhatsApp log (delivered, read, failed and why).
import { all, one, run } from "./db";
import { now } from "./time";
import { APP_URL, checkLink, createLink, markLinkUsed } from "./mail";
import { approvableRequests, canDecidePo, companies, getLines, loadWho, MrError, requestRef } from "./queries";
import * as mr from "./mr";
import { buildNav } from "./nav";
import { money, qtyFmt } from "./shared";
import { approvalMessage, openMessage, sendLogged, waNumber } from "./whatsapp";

const REASON_MS = 30 * 60_000;
const first = (s: string) => (s.split(/(?<=\.)\s/)[0] || s).trim();

type Inbound = { id: string; from: string; type: string; text?: { body: string }; interactive?: { type: string; button_reply?: { id: string; title: string } } };

/** The user behind a WhatsApp number (phone saved with the WhatsApp tick on the Users page). */
async function userByPhone(from: string) {
  return await one<any>("SELECT id, name FROM users WHERE active=1 AND phone_whatsapp=1 AND REPLACE(phone, '+', '')=?", from);
}

export async function handleWebhook(payload: any): Promise<void> {
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const v = change?.value || {};
      for (const s of v.statuses || []) await status(s);
      for (const m of v.messages || []) await message(m as Inbound);
    }
  }
}

const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
async function status(s: any) {
  const row = await one<any>("SELECT id, status FROM mr_wa_log WHERE wa_id=? AND kind<>'in'", String(s?.id || ""));
  if (!row || !(s.status in RANK) || (RANK[s.status] ?? 0) <= (RANK[row.status] ?? 0)) return;
  const e = s.errors?.[0];
  const why = e ? `${e.error_data?.details || e.message || e.title || "Failed"}${e.code ? ` [${e.code}]` : ""}${e.code === 131047 ? " (more than 24 hours since they last wrote: they get it when they send hi)" : ""}` : null;
  await run("UPDATE mr_wa_log SET status=?, error=COALESCE(?, error) WHERE id=?", s.status, why, row.id);
}

async function message(m: Inbound) {
  const from = waNumber(m.from);
  if (!from || !m.id) return;
  // Meta may send the same message twice: each one is handled once.
  if (await one("SELECT id FROM mr_wa_log WHERE wa_id=? AND kind='in'", m.id)) return;
  const user = await userByPhone(from);
  const said = m.type === "text" ? m.text?.body?.trim() || "" : m.interactive?.button_reply?.title || `(${m.type})`;
  await run("INSERT INTO mr_wa_log (user_id, to_phone, subject, kind, status, wa_id, created_at) VALUES (?,?,?,?,?,?,?)", user?.id ?? null, from, said.slice(0, 500), "in", "received", m.id, now());
  await run(`INSERT INTO mr_wa_contacts (phone, user_id, last_in_ms) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), last_in_ms=VALUES(last_in_ms)`, from, user?.id ?? null, Date.now());
  const say = (text: string, url?: string, label?: string) => sendLogged(null, user?.id ?? null, from, text.split("\n")[0], "reply", openMessage(from, text, url, label));
  if (!user) {
    await say("This WhatsApp number is not linked to a Procurement user. Ask the Owner/Admin to add it on the Users page, with the WhatsApp tick.");
    return;
  }
  const contact = await one<any>("SELECT pending, pending_at FROM mr_wa_contacts WHERE phone=?", from);
  const button = m.type === "interactive" && m.interactive?.type === "button_reply" ? m.interactive.button_reply?.id || "" : "";
  const b = /^(ap|rj):(request|po):([A-Za-z0-9_-]+)$/.exec(button);
  if (b) {
    await run("UPDATE mr_wa_contacts SET pending=NULL, pending_at=NULL WHERE phone=?", from);
    if (b[1] === "ap") return await say(await decide(user.id, b[2] as "request" | "po", b[3], "approve"));
    await run("UPDATE mr_wa_contacts SET pending=?, pending_at=? WHERE phone=?", button, String(Date.now()), from);
    return await say("Why are you rejecting it? Reply with the reason, or send cancel.");
  }
  const waiting = contact?.pending && Date.now() - Number(contact.pending_at) < REASON_MS ? /^rj:(request|po):([A-Za-z0-9_-]+)$/.exec(contact.pending) : null;
  if (waiting && m.type === "text" && said) {
    await run("UPDATE mr_wa_contacts SET pending=NULL, pending_at=NULL WHERE phone=?", from);
    if (/^cancel$/i.test(said)) return await say("Not rejected. Nothing was changed.");
    return await say(await decide(user.id, waiting[1] as "request" | "po", waiting[2], "reject", said));
  }
  await tasks(user, from);
}

/** Approve or reject with a one-click token: the same as the email buttons, and only for the person it was sent to. */
export async function decide(userId: number, kind: "request" | "po", token: string, action: "approve" | "reject", reason = ""): Promise<string> {
  const c = await checkLink(token, kind);
  if (!c.ok) return c.reason;
  const row = c.row;
  if (Number(row.user_id) !== userId) return "These buttons were sent to someone else.";
  const ent = await one<any>(`SELECT company_id, number FROM ${kind === "request" ? "mr_requests" : "mr_pos"} WHERE id=?`, row.entity_id);
  if (!ent) return "This no longer exists.";
  const who = await loadWho(userId, ent.company_id);
  if (!who) return "Your account is not active.";
  try {
    let notice: string;
    if (kind === "request") {
      const pending = (await getLines(row.entity_id)).filter((l) => l.status === "pending_approval");
      if (!pending.length) return `Nothing on ${ent.number} is waiting for approval any more.`;
      notice = (await mr.approve({ cid: ent.company_id, who }, row.entity_id, pending.map((l) => ({ line_id: l.id, action, reason })), "WhatsApp")).notice || "";
    } else {
      notice = (await mr.decidePo({ cid: ent.company_id, who }, row.entity_id, action === "approve", reason, "WhatsApp")).notice || "";
    }
    await markLinkUsed(row.id, action);
    return `${action === "approve" ? "✅ Approved" : "❌ Rejected"}: ${ent.number}.${notice ? ` ${first(notice)}` : ""}`;
  } catch (e) {
    if (e instanceof MrError) return e.message;
    console.error("[whatsapp] decide", e);
    return "Something went wrong. Please use the app.";
  }
}

/** "hi": what is waiting for this person in every company, then one Approve / Reject message per approval (up to 5). */
async function tasks(user: { id: number; name: string }, to: string) {
  const name = user.name.split(/\s+/)[0];
  const lines: string[] = [];
  const approvals: { title: string; summary: string; kind: "request" | "po"; id: number }[] = [];
  const list = await companies();
  for (const co of list) {
    const who = await loadWho(user.id, co.id);
    if (!who) continue;
    const nav = await buildNav({ cid: co.id, who, company: co, companies: list, settings: {} } as any);
    const waiting = nav.filter((n) => n.count && n.waiting).map((n) => `• ${n.count} ${n.waiting} (${n.label})`);
    if (waiting.length) lines.push(...(list.length > 1 ? [`*${co.name}*`] : []), ...waiting);
    for (const r of await approvableRequests(co.id, who)) {
      const ls = (await getLines(r.id)).filter((l) => l.status === "pending_approval");
      approvals.push({ kind: "request", id: r.id, title: `Approval to buy: ${requestRef(r)} (${r.site_name})`,
        summary: [`Raised by ${r.requester_name}. Not in stock:`, ...ls.slice(0, 8).map((l) => `• ${qtyFmt(l.approved_qty ?? l.qty)} ${l.unit} ${l.description}`), ls.length > 8 ? `• and ${ls.length - 8} more` : ""].filter(Boolean).join("\n") });
    }
    if (await canDecidePo(co.id, who)) {
      for (const p of await all<any>(`SELECT p.id, p.number, s.name supplier_name, t.name site_name, COALESCE(SUM(pl.qty*pl.unit_price),0) total
          FROM mr_pos p JOIN co_suppliers s ON s.id=p.supplier_id JOIN mr_sites t ON t.id=p.site_id LEFT JOIN mr_po_lines pl ON pl.po_id=p.id
          WHERE p.company_id=? AND p.status='pending_approval' GROUP BY p.id ORDER BY p.id`, co.id)) {
        approvals.push({ kind: "po", id: p.id, title: `Purchase approval: ${p.number}`, summary: `${p.supplier_name} · ${p.site_name} · AED ${money(Number(p.total))} before VAT` });
      }
    }
  }
  const text = lines.length
    ? [`Hello ${name}. Waiting for you:`, ...lines, approvals.length ? "Approve or reject below." : ""].filter(Boolean).join("\n")
    : `Hello ${name}. Nothing is waiting for you right now. For the next 24 hours you will get Procurement messages here.`;
  await sendLogged(null, user.id, to, `Hello ${name}`, "reply", openMessage(to, text, `${APP_URL}/home`, "Open the app"));
  for (const a of approvals.slice(0, 5)) {
    const token = await createLink(a.kind, a.id, user.id);
    await sendLogged(null, user.id, to, a.title, "approval", approvalMessage(to, a.title, a.summary, { kind: a.kind, token }, `${APP_URL}/${a.kind === "request" ? "requests" : "pos"}/${a.id}`));
  }
  if (approvals.length > 5) await sendLogged(null, user.id, to, "More approvals", "reply", openMessage(to, `And ${approvals.length - 5} more approvals in the app.`, `${APP_URL}/approvals`, "Approvals"));
}
