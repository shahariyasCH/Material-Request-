// The agents (lib/agents.ts): the Stock agent checks stock on submit, the Closing agent closes finished requests, the
// Accounts agent gives the supplier an upload link and reminds Accounts of unpaid proformas, the LPO agent fills an LPO
// from a chat. Each agent is switched on here per test (the other tests run with them off).
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { all, one, run, val } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import * as A from "../../lib/assistant";
import * as auto from "../../lib/automation";
import { agentCtx, agentOn, supplierLink } from "../../lib/agents";
import { lpoData, lpoTurn, type LpoData, type LpoDraft } from "../../lib/chat-lpo";
import { saveChatDraft } from "../../lib/assistant-save";
import { daysFromToday, now } from "../../lib/time";
import { LINE_STATUS } from "../../lib/shared";

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => {
  await freshDb();
  H = await helpers();
});

const on = async (...keys: string[]) => { for (const k of keys) await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,?,'1') ON DUPLICATE KEY UPDATE value='1'", H.madar, k); };
const off = async (k: string) => run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,?,'0') ON DUPLICATE KEY UPDATE value='0'", H.madar, k);
const lines = async (rid: number) => await q.getLines(rid);
const mails = async (like: string) => await all<any>("SELECT * FROM mr_mail_log WHERE subject LIKE ? ORDER BY id", `%${like}%`);
const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));

/** Raised and submitted by the engineer at JVC (seed stock at JVC: 120 bags of cement, no plywood). */
async function raise(ls: { description: string; unit: string; qty: number }[]) {
  const id = (await mr.saveDraft(await H.eng(), null, H.header({ type: "mixed" }), ls.map((l) => ({ ...l, est_price: 10 })))).id!;
  const sub = await mr.submitRequest(await H.eng(), id);
  return { id, notice: sub.notice || "" };
}

// ---------------------------------------------------------------- switches
test("agents: on by default in the app, off in these tests unless switched on; Settings saves the switches", async () => {
  assert.equal(await agentOn(H.madar, "stock"), false); // MR_AGENTS_DEFAULT=0 in tests
  process.env.MR_AGENTS_DEFAULT = "1";
  try { assert.equal(await agentOn(H.madar, "stock"), true); } finally { process.env.MR_AGENTS_DEFAULT = "0"; }
  assert.equal(await agentOn(H.madar, "request"), true); // the chat agents have no switch
  await mr.saveSettings(await H.test(), { agent_stock: "1", agent_close: "yes", agent_accounts: "0" });
  assert.equal(await agentOn(H.madar, "stock"), true);
  assert.equal(await agentOn(H.madar, "closing"), false); // only "1" is on
  assert.equal(await agentOn(H.madar, "accounts"), false);
  // An agent can do store and closing work, never approve, buy or pay.
  const ag = agentCtx(H.madar, "stock").who;
  assert.equal(q.keepsSite(ag, H.jvc), true);
  assert.equal(q.canApproveRequests(ag), false);
  assert.equal(q.canLogPayment(ag), false);
  assert.equal(await q.canDecidePo(H.madar, ag), false);
});

// ---------------------------------------------------------------- stock agent
test("stock agent: on submit, what the store has is In stock, the rest goes to the approver; the store is told", async () => {
  await on("agent_stock");
  const r = await raise([
    { description: "Cement OPC 50kg", unit: "bag", qty: 20 }, // 120 in stock
    { description: "Plywood 18mm", unit: "sheet", qty: 5 }, // none in stock
    { description: "Blue tarpaulin", unit: "pcs", qty: 3 }, // not on the stock list
  ]);
  const ls = await lines(r.id);
  assert.deepEqual(ls.map((l) => [l.description, l.status]), [["Cement OPC 50kg", "in_stock"], ["Plywood 18mm", "pending_approval"], ["Blue tarpaulin", "pending_approval"]]);
  assert.match(r.notice, /Madhralwadhi checked stock: 1 in stock \(ready to issue\), 2 not in stock \(sent to the approver to buy\)/);
  const hist = await q.history("request", r.id);
  assert.ok(hist.some((h: any) => h.action === "Line 1 stock checked" && h.user_name === "Madhralwadhi (stock check)" && h.user_id === null));
  assert.equal((await mails("ready to issue")).length > 0, true, "the store hears the result");
  assert.equal((await mails("check stock")).length, 0, "nobody is asked to check stock again");
  assert.ok((await mails("approval to buy needed")).length > 0, "the approver is asked to approve the rest");
});

test("stock agent: nothing in stock → the approval to buy is the only email; approved lines are Ready to buy", async () => {
  await on("agent_stock");
  const before = Number((await all<any>("SELECT MAX(id) m FROM mr_mail_log"))[0]?.m || 0);
  const r = await raise([{ description: "Plywood 18mm", unit: "sheet", qty: 5 }, { description: "Blue tarpaulin", unit: "pcs", qty: 3 }]);
  assert.deepEqual((await lines(r.id)).map((l) => l.status), ["pending_approval", "pending_approval"]);
  const sent = await all<any>("SELECT subject FROM mr_mail_log WHERE id > ? AND subject NOT LIKE '%for information%'", before);
  assert.ok(sent.length > 0 && sent.every((m: any) => /approval to buy needed/.test(m.subject)), `only the approval email: ${sent.map((m: any) => m.subject).join(" | ")}`);
  assert.equal(LINE_STATUS.to_buy, "Ready to buy");
});

test("stock agent: part in stock is split; switched off, the store keeper checks as before", async () => {
  await on("agent_stock");
  const r = await raise([{ description: "Cement OPC 50kg", unit: "bag", qty: 150 }]);
  assert.deepEqual((await lines(r.id)).map((l) => [l.status, Number(l.qty)]), [["in_stock", 120], ["pending_approval", 30]]);
  await off("agent_stock");
  const r2 = await raise([{ description: "Cement OPC 50kg", unit: "bag", qty: 5 }]);
  assert.equal((await lines(r2.id))[0].status, "approved_stock_check");
  assert.doesNotMatch(r2.notice, /Madhralwadhi/);
});

test("stock agent: an amended line is checked again straight away", async () => {
  await on("agent_stock");
  const r = await raise([{ description: "Plywood 18mm", unit: "sheet", qty: 5 }]);
  const l = (await lines(r.id))[0];
  const res = await mr.amendLine(await H.eng(), l.id, { description: "Cement OPC 50kg", unit: "bag", qty: 10 }, "wrong item");
  assert.equal((await lines(r.id))[0].status, "in_stock");
  assert.match(res.notice || "", /Madhralwadhi/);
});

// ---------------------------------------------------------------- closing agent
test("closing agent: closes the request once every line is finished, not before", async () => {
  await on("agent_stock", "agent_close");
  const r = await raise([{ description: "Cement OPC 50kg", unit: "bag", qty: 20 }, { description: "Plywood 18mm", unit: "sheet", qty: 5 }]);
  const [cement, ply] = await lines(r.id);
  const iss = await mr.issueGin(await H.store(), { request_id: r.id, location: "GF slab", lines: [{ line_id: cement.id }] });
  assert.equal((await q.getRequest(r.id, H.madar)).closed_at, null, "plywood still waits for approval");
  assert.doesNotMatch(iss.notice || "", /Madhralwadhi/);
  const dec = await mr.approve(await H.test(), r.id, [{ line_id: ply.id, action: "reject", reason: "not needed" }]);
  assert.ok((await q.getRequest(r.id, H.madar)).closed_at, "closed when the last line finished");
  assert.match(dec.notice || "", /Madhralwadhi closed/);
  assert.ok((await q.history("request", r.id)).some((h: any) => h.action === "Closed" && h.user_name === "Madhralwadhi (closing)"));
});

test("closing agent: items left in the store keep the request open; the reminder sweep closes finished ones", async () => {
  await on("agent_stock");
  const r = await raise([{ description: "Cement OPC 50kg", unit: "bag", qty: 20 }]);
  await mr.issueGin(await H.store(), { request_id: r.id, location: "GF slab", lines: [{ line_id: (await lines(r.id))[0].id }] });
  assert.equal((await q.getRequest(r.id, H.madar)).closed_at, null, "closing agent off: stays open");
  const kept = await raise([{ description: "Cement OPC 50kg", unit: "bag", qty: 5 }]); // in stock, not issued
  await on("agent_close");
  const out = await auto.runAutomation({ anyHour: true });
  assert.ok(out.some((x) => x.includes(`closed by Madhralwadhi`)));
  assert.ok((await q.getRequest(r.id, H.madar)).closed_at);
  assert.equal((await q.getRequest(kept.id, H.madar)).closed_at, null, "in stock, not issued: the store keeper decides");
});

test("Not issue: lines kept in store with the reason, stock freed, and the closing agent closes the request", async () => {
  await on("agent_stock", "agent_close");
  const r = await raise([{ description: "Cement OPC 50kg", unit: "bag", qty: 20 }, { description: "Cement OPC 50kg", unit: "bag", qty: 4 }]);
  const [a, b] = await lines(r.id);
  assert.equal(a.status, "in_stock");
  const sk = await H.store();
  await refuses(() => mr.notIssue(sk, r.id, [a.id], " "), /reason/);
  await refuses(() => mr.notIssue(sk, r.id, [], "site cancelled"), /Tick/);
  await mr.issueGin(await H.store(), { request_id: r.id, location: "GF slab", lines: [{ line_id: a.id }] });
  await refuses(() => mr.notIssue(sk, r.id, [a.id], "site cancelled"), /not waiting in the store/);
  const res = await mr.notIssue(await H.store(), r.id, [b.id], "Site cancelled the work");
  const after = (await lines(r.id)).find((l: any) => l.id === b.id);
  assert.equal(after.status, "kept_in_store");
  assert.equal(after.not_issued_reason, "Site cancelled the work");
  assert.ok((await q.getRequest(r.id, H.madar)).closed_at, "nothing left: closed by the agent");
  assert.match(res.notice || "", /not issued[^]*Madhralwadhi closed/);
  assert.ok((await q.history("request", r.id)).some((h: any) => h.action === `Line ${b.line_no} not issued`));
});

// ---------------------------------------------------------------- accounts agent
/** Plywood approved to buy and on an LPO that was sent to Al Noor. */
async function sentPo() {
  await on("agent_stock");
  const r = await raise([{ description: "Plywood 18mm", unit: "sheet", qty: 5 }]);
  const lid = (await lines(r.id))[0].id;
  await mr.approve(await H.test(), r.id, [{ line_id: lid, action: "approve" }]);
  const po = await mr.createPo(await H.coord(), { site_id: H.jvc, supplier_id: await alnoor(), payment_terms: "Cash" }, [{ request_line_id: lid, qty: 5, unit_price: 40 }]);
  if ((await q.getPo(po.id!, H.madar)).status === "approved") await mr.poTransition(await H.coord(), po.id!, "sent");
  return po.id!;
}
const tokenOf = (link: string | null) => link!.replace("/supplier/", "");

test("accounts agent: the LPO email carries the supplier's private upload link; off, it does not", async () => {
  await on("agent_accounts");
  const id = await sentPo();
  const link = await supplierLink(H.madar, id);
  assert.match(link!, /^\/supplier\/[\w-]{30,}$/);
  assert.equal(await supplierLink(H.madar, id), link, "the same link every time");
  const mail = (await mails("Local Purchase Order")).at(-1);
  assert.ok(mail.html.includes(link!), "the link is in the email");
  assert.ok(await mr.poByToken(tokenOf(link)));
  await off("agent_accounts");
  assert.equal(await supplierLink(H.madar, id), null);
  assert.equal(await mr.poByToken(tokenOf(link)), null, "switched off: the link stops working");
});

test("accounts agent: the supplier uploads a proforma and a tax invoice; Accounts get them; bad links and fields are refused", async () => {
  await on("agent_accounts");
  const id = await sentPo();
  const token = tokenOf(await supplierLink(H.madar, id));
  await refuses(() => mr.supplierUpload("not-a-real-token-at-all-xxxx", "proforma", { file: "pi-c1-x.pdf" }), /not valid/);
  await refuses(() => mr.supplierUpload(token, "proforma", { file: "" }), /Choose the file/);
  await refuses(() => mr.supplierUpload(token, "tax_invoice", { file: "ti-c1-a.pdf", amount: 210 }), /tax invoice number/);
  await refuses(() => mr.supplierUpload(token, "tax_invoice", { file: "ti-c1-a.pdf", doc_ref: "TI-9" }), /amount/);
  const pf = await mr.supplierUpload(token, "proforma", { file: "pi-c1-a.pdf", original_name: "proforma.pdf", doc_ref: "PF-1", amount: 210 });
  assert.match(pf.notice || "", /proforma invoice for LPO-.* was received/);
  const ti = await mr.supplierUpload(token, "tax_invoice", { file: "ti-c1-b.pdf", doc_ref: "TI-9", amount: 210, doc_date: daysFromToday(0) });
  assert.match(ti.notice || "", /tax invoice/);
  const docs = await q.poDocs(id);
  assert.deepEqual(docs.map((d: any) => [d.kind, d.uploaded_by_name]).sort(), [["proforma", "Supplier (upload link)"], ["tax_invoice", "Supplier (upload link)"]]);
  assert.ok((await q.getPo(id, H.madar)).proforma_at, "the proforma counts for payment");
  assert.ok((await mails("Proforma invoice to pay")).some((m) => m.to_addr === "accounts@demo.local" || m.intended_to === "accounts@demo.local"));
  assert.ok((await mails("Tax invoice received")).length > 0);
  assert.ok((await q.history("po", id)).some((h: any) => h.action === "Tax invoice uploaded by the supplier" && h.user_name === "Madhralwadhi (accounts)"));
  await mr.poTransition(await H.coord(), id, "cancelled").catch(() => {}); // sent, nothing received: may be cancelled
  if ((await q.getPo(id, H.madar)).status === "cancelled") assert.equal(await mr.poByToken(token), null, "a cancelled LPO's link stops working");
});

test("accounts agent: staff can upload a tax invoice on the LPO too", async () => {
  const id = await sentPo();
  const r = await mr.uploadProforma(await H.acc(), id, { file: "ti-c1-staff.pdf", doc_ref: "TI-1", amount: 210, kind: "tax_invoice" });
  assert.match(r.notice || "", /Tax invoice saved/);
  assert.equal((await q.poDocs(id))[0].kind, "tax_invoice");
  assert.equal((await q.getPo(id, H.madar)).proforma_at, null, "a tax invoice is not a proforma");
});

test("accounts agent: Accounts are reminded once of a proforma left unpaid; a new proforma starts the clock again", async () => {
  const id = await sentPo();
  await mr.uploadProforma(await H.coord(), id, { file: "pi-c1-old.pdf", doc_ref: "PF-1", amount: 210 });
  await run("UPDATE mr_pos SET proforma_at=? WHERE id=?", now(new Date(Date.now() - 4 * 86400_000)), id);
  const first = await auto.runAutomation({ anyHour: true });
  assert.ok(first.some((x) => x.includes("unpaid reminder (1)")));
  const sent = await mails("still unpaid");
  assert.equal(sent.length > 0, true);
  assert.ok(sent[0].html.includes((await q.getPo(id, H.madar)).number));
  const again = await auto.runAutomation({ anyHour: true });
  assert.ok(!again.some((x) => x.includes("unpaid reminder")), "once only");
  await mr.uploadProforma(await H.coord(), id, { file: "pi-c1-new.pdf", doc_ref: "PF-2", amount: 205 });
  assert.equal((await q.getPo(id, H.madar)).unpaid_reminded_at, null);
  await run("UPDATE mr_settings SET value='0' WHERE company_id=? AND name='auto_unpaid_days'", H.madar).catch(() => {});
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?, 'auto_unpaid_days', '0') ON DUPLICATE KEY UPDATE value='0'", H.madar);
  await run("UPDATE mr_pos SET proforma_at=? WHERE id=?", now(new Date(Date.now() - 9 * 86400_000)), id);
  assert.ok(!(await auto.runAutomation({ anyHour: true })).some((x) => x.includes("unpaid reminder")), "0 = off");
  await mr.logPayment(await H.acc(), id, "TT-1");
});

// ---------------------------------------------------------------- LPO agent (chat)
/** Plywood (10) and cement (80 of 200, the rest is in stock) approved to buy at JVC. */
async function toBuy() {
  await on("agent_stock");
  const r = await raise([{ description: "Plywood 18mm", unit: "sheet", qty: 10 }, { description: "Cement OPC 50kg", unit: "bag", qty: 200 }]);
  const waiting = (await lines(r.id)).filter((l) => l.status === "pending_approval");
  await mr.approve(await H.test(), r.id, waiting.map((l) => ({ line_id: l.id, action: "approve" as const })));
  const req = await q.getRequest(r.id, H.madar);
  return { id: r.id, number: String(req.number), data: await lpoData(H.madar) };
}
const empty = (): LpoDraft => A.emptyDraft("lpo") as LpoDraft;
const say = (data: LpoData, d: LpoDraft, text: string) => { const o = lpoTurn(data, d, text); return { ...o, draft: A.cleanDraft("lpo", data, o.draft) as LpoDraft }; };
const desc = (data: LpoData, d: LpoDraft) => d.lines.map((l) => { const pl = data.requests.flatMap((r) => r.lines).find((x) => x.id === l.request_line_id)!; return [pl.description, l.qty, l.unit_price]; });

test("LPO chat: who may use it", async () => {
  assert.equal(A.canChat((await H.coord()).who, "lpo"), true);
  assert.equal(A.canChat((await H.store()).who, "lpo"), false);
  assert.equal(A.canChat((await H.eng()).who, "lpo"), false);
});

test("LPO chat: everything in one message goes straight to the summary; 'at 18' is a price, not a time", async () => {
  const { number, data } = await toBuy();
  assert.equal(data.requests.length, 1);
  assert.deepEqual(data.requests[0].lines.map((l) => [l.description, l.qty]), [["Plywood 18mm", 10], ["Cement OPC 50kg", 80]]);
  const o = say(data, empty(), `LPO for ${number} from al noor, plywood 45, cement at 18 dirham, deliver tomorrow, 30 days credit`);
  assert.equal(o.draft.ask, "ready", o.reply);
  assert.equal(o.draft.supplier_id, await alnoor());
  assert.deepEqual(desc(data, o.draft), [["Plywood 18mm", 10, 45], ["Cement OPC 50kg", 80, 18]]);
  assert.equal(o.draft.delivery_date, daysFromToday(1));
  assert.equal(o.draft.payment_terms, "30 days credit");
  assert.match(o.reply, /Supplier: Al Noor Building Materials LLC/);
  assert.match(o.reply, /Total AED 1,984.50/);
  assert.match(o.reply, /Say yes to save it as a draft LPO/);
  const plain = say(data, empty(), `request ${Number(number.split("-").pop())} from al noor, cement at 18`);
  assert.equal(plain.draft.delivery_date, null, "no delivery date was said");
});

test("LPO chat: missing things are asked together; bare prices fill them in order; changes and removals", async () => {
  const { number, data } = await toBuy();
  let o = say(data, empty(), number);
  assert.match(o.reply, /Please tell me:\n- the supplier\n- the price of Plywood 18mm/);
  assert.match(o.reply, /- the price of Cement OPC 50kg/);
  o = say(data, o.draft, "from gulf steel");
  assert.equal(o.draft.supplier_id, Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", H.madar)));
  o = say(data, o.draft, "45 and 18");
  assert.deepEqual(desc(data, o.draft), [["Plywood 18mm", 10, 45], ["Cement OPC 50kg", 80, 18]]);
  assert.equal(o.draft.ask, "ready");
  o = say(data, o.draft, "make plywood 4");
  assert.deepEqual(desc(data, o.draft)[0], ["Plywood 18mm", 4, 45]);
  o = say(data, o.draft, "plywood 20 sheets at 40");
  assert.deepEqual(desc(data, o.draft)[0], ["Plywood 18mm", 4, 40], "more than approved is refused, the price is taken");
  assert.match(o.reply, /Only 10 sheets of Plywood 18mm are approved/);
  o = say(data, o.draft, "remove 2");
  assert.deepEqual(desc(data, o.draft), [["Plywood 18mm", 4, 40]]);
  assert.match(o.reply, /Removed Cement OPC 50kg/);
  o = say(data, o.draft, "no");
  assert.match(o.reply, /Say what to change/);
});

test("LPO chat: requests and suppliers to choose from by number; unknown supplier is said plainly", async () => {
  const { data: d0 } = await toBuy();
  await run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?, 'Al Noor Trading LLC', ?)", H.madar, now());
  await run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?, 'Al Noor Steel LLC', ?)", H.madar, now()); // "al noor" is not all of its name
  const data = await lpoData(H.madar);
  let o = say(data, empty(), "hello");
  assert.equal(o.draft.ask, "request");
  assert.match(o.reply, /Which request is this LPO for\?\n1\. MRF-/);
  o = say(data, o.draft, "1");
  assert.equal(o.draft.lines.length, 2);
  o = say(data, o.draft, "from al noor");
  assert.match(o.reply, /Which supplier do you mean\?\n1\. Al Noor/);
  o = say(data, o.draft, "2");
  assert.ok(o.draft.supplier_id);
  const x = say(data, empty(), `from zzz unknown co, plywood 45`);
  assert.match(x.reply, /could not find a supplier called "zzz unknown co/);
  assert.ok(d0.requests.length >= 1);
});

test("LPO chat: 'same prices as last time' uses the last LPO prices; yes saves a DRAFT LPO, nothing goes to the supplier", async () => {
  const first = await toBuy();
  let o = say(first.data, empty(), `${first.number} from al noor, plywood 45, cement 18`);
  const saved = await saveChatDraft(await H.coord(), "lpo", o.draft);
  assert.equal(saved.ok, true, saved.ok ? "" : saved.message);
  if (!saved.ok) return;
  assert.match(saved.message, /Saved as draft LPO-/);
  const poId = Number(saved.href.split("/").pop());
  const po = await q.getPo(poId, H.madar);
  assert.equal(po.status, "draft");
  assert.equal((await mails("Local Purchase Order")).length, 0, "the supplier is not emailed from the chat");
  assert.equal(saved.form, `/print/po/${poId}`);
  // The last prices are only from LPOs that went out: submit this one, then a second request uses them.
  await mr.submitPoDraft(await H.coord(), poId);
  const second = await toBuy();
  o = say(second.data, empty(), `${second.number} from al noor, same prices as last time`);
  assert.deepEqual(desc(second.data, o.draft).map((x) => x[2]), [45, 18]);
  assert.equal(o.draft.ask, "ready");
  // And through the whole chat turn, "yes" asks the screen to save.
  const turn = await A.chatTurn("lpo", second.data, [{ role: "user", text: "yes" }], o.draft);
  assert.ok(turn.ok && (turn.draft as LpoDraft).ask === "send" && turn.ready);
});

test("LPO chat: the draft from the phone is checked again: lines of another site, unknown ids and silly numbers are dropped", async () => {
  const { data } = await toBuy();
  const [ply, cem] = data.requests[0].lines;
  const d = A.cleanDraft("lpo", data, { supplier_id: 999999, lines: [{ request_line_id: ply.id, qty: 999, unit_price: -5 }, { request_line_id: 123456, qty: 1, unit_price: 1 }, { request_line_id: cem.id, qty: 3, unit_price: 18 }] }) as LpoDraft;
  assert.equal(d.supplier_id, null);
  assert.deepEqual(d.lines.map((l) => [l.request_line_id, l.qty, l.unit_price]), [[ply.id, 10, null], [cem.id, 3, 18]]);
  assert.deepEqual(A.missingFor("lpo", data, d), ["the supplier", "the price of Plywood 18mm"]);
});
