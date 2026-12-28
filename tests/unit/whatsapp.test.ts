// WhatsApp beside the emails, free (lib/whatsapp.ts) and the reply listener (lib/wa-bot.ts, app/api/whatsapp/webhook):
// approvals carry Approve / Reject buttons that decide as that person; "hi" opens the free 24 hours and lists what is
// waiting; messages to someone whose 24 hours ran out wait for their hi; Meta's signature is required.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { all, one, run } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { APP_URL, sendToMany, button } from "../../lib/mail";
import { decisionOf, linksFrom, saveWaSettings, summaryOf, waIdle, waMessage, waNumber, sendTestWhatsApp } from "../../lib/whatsapp";
import { handleWebhook } from "../../lib/wa-bot";
import { GET, POST } from "../../app/api/whatsapp/webhook/route";

let H: Awaited<ReturnType<typeof helpers>>;
const got: { path: string; auth: string; body: any }[] = [];
let reply: { status: number; body: any } = { status: 200, body: { messages: [{ id: "wamid.OUT" }] } };
const server = http.createServer((req, res) => {
  let data = "";
  req.on("data", (c) => { data += c; });
  req.on("end", () => {
    got.push({ path: req.url || "", auth: String(req.headers.authorization || ""), body: JSON.parse(data || "{}") });
    res.writeHead(reply.status, { "Content-Type": "application/json" }).end(JSON.stringify(reply.body));
  });
});
const ENV = ["WHATSAPP_BASE_URL", "WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_APP_SECRET"];
before(async () => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r())); });
after(() => { server.close(); for (const k of ENV) delete process.env[k]; });
beforeEach(async () => {
  await freshDb(); H = await helpers(); got.length = 0;
  reply = { status: 200, body: { messages: [{ id: "wamid.OUT" }] } };
  Object.assign(process.env, {
    WHATSAPP_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}/v25.0`, WHATSAPP_TOKEN: "test-token", WHATSAPP_PHONE_NUMBER_ID: "1547017751819506",
    WHATSAPP_VERIFY_TOKEN: "listen-word", WHATSAPP_APP_SECRET: "app-secret",
  });
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
});

const APPROVER = "971501234567", ENGINEER = "971509998877";
async function phones() {
  const t = await H.test(), e = await H.eng();
  await run("UPDATE users SET phone=?, phone_whatsapp=1 WHERE id=?", `+${APPROVER}`, t.who.id);
  await run("UPDATE users SET phone=?, phone_whatsapp=1 WHERE id=?", `+${ENGINEER}`, e.who.id);
  return { approver: t.who.id, engineer: e.who.id };
}
/** Raised and submitted by the engineer at JVC: plywood is not in stock, so it goes to the approver. */
async function raise(desc = "Plywood 18mm") {
  const id = (await mr.saveDraft(await H.eng(), null, H.header({ type: "mixed" }), [{ description: desc, unit: "sheet", qty: 5, est_price: 10 }])).id!;
  await mr.submitRequest(await H.eng(), id);
  await waIdle();
  return id;
}
let n = 0;
const inbound = async (from: string, msg: any) => { await handleWebhook({ entry: [{ changes: [{ value: { messages: [{ id: `wamid.in${++n}`, from, ...msg }] } }] }] }); await waIdle(); };
const text = (from: string, body: string) => inbound(from, { type: "text", text: { body } });
const tap = (from: string, id: string, title = "Approve") => inbound(from, { type: "interactive", interactive: { type: "button_reply", button_reply: { id, title } } });
const sentTo = (to: string) => got.filter((g) => g.body.to === to);
const bodyText = (g: any) => g.body.text?.body || g.body.interactive?.body?.text || "";
const buttons = (g: any) => (g.body.interactive?.action?.buttons || []).map((b: any) => b.reply.id as string);

test("message: Approve / Reject reply buttons carry the email's one-click token; other emails get an Open button", () => {
  const html = `<p>Dear X,</p><p>The store checked stock.</p>${button(`${APP_URL}/email/request?t=abc_123&a=approve`, "Approve all")}${button(`${APP_URL}/email/request?t=abc_123&a=reject`, "Reject")}${button(`${APP_URL}/requests/7`, "Open")}`;
  const links = linksFrom(html, APP_URL);
  assert.deepEqual(decisionOf(links.approve), { kind: "request", token: "abc_123" });
  const a = waMessage(APPROVER, "Low stock — approval to buy needed: MRF-1", links, APP_URL, "Dear X,\nThe store checked stock.\nApprove all: https://x");
  assert.equal(a.kind, "approval");
  assert.deepEqual(buttons(a), ["ap:request:abc_123", "rj:request:abc_123"]);
  assert.match(a.body.interactive.body.text, /\*Low stock — approval to buy needed: MRF-1\*\n\nThe store checked stock\./);
  const u = waMessage(APPROVER, "LPO sent", { open: `${APP_URL}/pos/3` }, APP_URL);
  assert.deepEqual([u.kind, u.body.interactive.type, u.body.interactive.action.parameters.url], ["update", "cta_url", `${APP_URL}/pos/3`]);
  assert.equal(summaryOf("Dear Ann,\nLine one\nOpen: https://a\nLine two"), "Line one\nLine two");
  assert.equal(waNumber("+971 50 123 4567"), "971501234567");
});

test("24-hour rule: no hi yet → the approval waits (nothing sent); hi → tasks with buttons; Approve decides as that person", async () => {
  const p = await phones();
  const rid = await raise();
  assert.equal(sentTo(APPROVER).length, 0, "nothing goes out before they write");
  assert.equal((await one<any>("SELECT status FROM mr_wa_log WHERE user_id=? AND kind='approval'", p.approver)).status, "waiting");
  await text(APPROVER, "hi");
  const [hello, approval] = sentTo(APPROVER);
  assert.match(bodyText(hello), /Hello Test\. Waiting for you:\n\*Madar Alwadi\*\n• 1 to approve \(Approvals\)/);
  assert.match(bodyText(approval), /Approval to buy: MRF-JVC-\d{4}-\d{4} \(JVC School Project\)[\s\S]*5 sheet Plywood 18mm/);
  const [ap] = buttons(approval);
  assert.match(ap, /^ap:request:/);
  await tap(APPROVER, ap);
  assert.equal((await q.getLines(rid))[0].status, "to_buy");
  assert.match(bodyText(sentTo(APPROVER).at(-1)), /^✅ Approved: MRF-/);
  assert.ok((await q.history("request", rid)).some((h: any) => /approved to buy/.test(h.action) && /WhatsApp/.test(h.note || "")));
  await tap(APPROVER, ap);
  assert.match(bodyText(sentTo(APPROVER).at(-1)), /already|no longer|used/i, "a button works once");
});

test("24 hours open: the approval goes straight out with buttons; Reject asks why, the next message is the reason", async () => {
  await phones();
  await text(APPROVER, "hi");
  got.length = 0;
  const rid = await raise();
  const msg = sentTo(APPROVER).find((g) => buttons(g).length);
  assert.ok(msg, "approval sent with buttons");
  const rj = buttons(msg)[1];
  await tap(APPROVER, rj, "Reject");
  assert.match(bodyText(sentTo(APPROVER).at(-1)), /Why are you rejecting it\?/);
  assert.equal((await q.getLines(rid))[0].status, "pending_approval", "not rejected before the reason");
  await text(APPROVER, "Too expensive, use the old stock");
  const l = (await q.getLines(rid))[0];
  assert.deepEqual([l.status, l.reject_reason], ["rejected", "Too expensive, use the old stock"]);
  assert.match(bodyText(sentTo(APPROVER).at(-1)), /^❌ Rejected: MRF-/);
});

test("cancel stops a reject; someone else's button does nothing; an unknown number is told how to link it", async () => {
  await phones();
  await text(APPROVER, "hi");
  const rid = await raise();
  const [ap, rj] = buttons(sentTo(APPROVER).find((g) => buttons(g).length));
  await tap(APPROVER, rj, "Reject");
  await text(APPROVER, "cancel");
  assert.match(bodyText(sentTo(APPROVER).at(-1)), /Not rejected/);
  await text(ENGINEER, "hi");
  await tap(ENGINEER, ap);
  assert.match(bodyText(sentTo(ENGINEER).at(-1)), /sent to someone else/);
  assert.equal((await q.getLines(rid))[0].status, "pending_approval");
  await text("971555000111", "hello");
  assert.match(bodyText(sentTo("971555000111")[0]), /not linked to a Procurement user/);
});

test("delivery reports update the log; the same incoming message twice is handled once", async () => {
  await phones();
  await text(APPROVER, "hi");
  const out = await one<any>("SELECT * FROM mr_wa_log WHERE kind='reply' ORDER BY id LIMIT 1");
  await handleWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: out.wa_id, status: "read" }] } }] }] });
  assert.equal((await one<any>("SELECT status FROM mr_wa_log WHERE id=?", out.id)).status, "read");
  await handleWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: out.wa_id, status: "delivered" }] } }] }] });
  assert.equal((await one<any>("SELECT status FROM mr_wa_log WHERE id=?", out.id)).status, "read", "never goes back");
  const before = got.length;
  const same = { entry: [{ changes: [{ value: { messages: [{ id: "wamid.twice", from: APPROVER, type: "text", text: { body: "hi" } }] } }] }] };
  await handleWebhook(same); await handleWebhook(same); await waIdle();
  assert.equal(got.length - before, 1, "one answer");
});

test("listener address: Meta's verify check, and a POST without the right signature is refused", async () => {
  const ok = await GET(new Request(`${APP_URL}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=listen-word&hub.challenge=12345`));
  assert.deepEqual([ok.status, await ok.text()], [200, "12345"]);
  assert.equal((await GET(new Request(`${APP_URL}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`))).status, 403);
  await phones();
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: "wamid.sig", from: APPROVER, type: "text", text: { body: "hi" } }] } }] }] });
  const bad = await POST(new Request(`${APP_URL}/api/whatsapp/webhook`, { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=00" } }));
  assert.equal(bad.status, 401);
  assert.equal(got.length, 0);
  const sig = `sha256=${crypto.createHmac("sha256", "app-secret").update(raw).digest("hex")}`;
  const good = await POST(new Request(`${APP_URL}/api/whatsapp/webhook`, { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } }));
  await waIdle();
  assert.equal(good.status, 200);
  assert.equal(sentTo(APPROVER).length, 1);
});

test("off, no tick or no listener: nothing is sent and the step still goes through; without the listener messages go out", async () => {
  const p = await phones();
  await saveWaSettings(p.approver, { enabled: false });
  await raise();
  assert.equal(got.length, 0);
  assert.equal((await one<any>("SELECT status FROM mr_wa_log WHERE user_id=? ORDER BY id DESC LIMIT 1", p.approver)).status, "off");
  await saveWaSettings(p.approver, { enabled: true });
  delete process.env.WHATSAPP_APP_SECRET; // no listener: the 24 hours are not known, so it is sent
  await raise("Plywood 12mm");
  assert.ok(sentTo(APPROVER).some((g) => buttons(g).length));
  await run("UPDATE users SET phone_whatsapp=0 WHERE id=?", p.approver);
  got.length = 0;
  const note = await sendToMany(H.madar, [{ id: p.approver, name: "Test", email: "test@demo.local" }], "Update", () => "<p>x</p>");
  await waIdle();
  assert.equal(got.length, 0);
  assert.doesNotMatch(note, /WhatsApp/);
});

test("WhatsApp refuses: logged as failed with the reason; the test button sends a free message to the admin", async () => {
  const p = await phones();
  delete process.env.WHATSAPP_APP_SECRET;
  reply = { status: 401, body: { error: { message: "Invalid OAuth access token", code: 190 } } };
  await raise();
  const row = await one<any>("SELECT * FROM mr_wa_log WHERE user_id=? AND kind='approval'", p.approver);
  assert.equal(row.status, "failed");
  assert.match(row.error, /Invalid OAuth access token \[190\].*WHATSAPP_TOKEN/);
  reply = { status: 200, body: { messages: [{ id: "wamid.T" }] } };
  const r = await sendTestWhatsApp(H.madar, { id: p.approver, phone: `+${APPROVER}` }, APP_URL);
  assert.equal(r.ok, true);
  assert.match(bodyText(got.at(-1)), /Procurement test/);
  assert.equal(got.at(-1)!.body.type, "interactive", "free message, no template");
  assert.match((await sendTestWhatsApp(H.madar, { id: p.approver, phone: null }, APP_URL)).message, /Add your own phone/);
});
