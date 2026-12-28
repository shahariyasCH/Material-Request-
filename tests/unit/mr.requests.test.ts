// Unit tests for raising a request: saveDraft, submitRequest, MRF numbering, approval, request status.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { all, one, run, val } from "../../lib/db";
import { year, daysFromToday } from "../../lib/time";

type H = Awaited<ReturnType<typeof helpers>>;
let h: H;
beforeEach(async () => {
  await freshDb();
  h = await helpers();
});

const Y = () => year();
const L = (o: Partial<mr.LineIn> = {}): mr.LineIn => ({ description: "Cement OPC 50kg", unit: "bag", qty: 10, est_price: 18, ...o });
const lines = async (rid: number) => await q.getLines(rid);
const line = async (rid: number, no: number) => (await lines(rid)).find((l) => l.line_no === no)!;
const req = async (rid: number) => await q.getRequest(rid, h.madar);
const status = async (rid: number) => q.requestStatus(await req(rid), await lines(rid));
const draft = async (ls: mr.LineIn[] = [L()], o: Record<string, unknown> = {}, who?: Awaited<ReturnType<typeof h.eng>>) => { who ??= await h.eng(); return (await mr.saveDraft(who, null, h.header(o), ls)).id!; };
const submitted = async (ls: mr.LineIn[] = [L()], o: Record<string, unknown> = {}, who?: Awaited<ReturnType<typeof h.eng>>) => { who ??= await h.eng();
  const id = await draft(ls, o, who);
  await mr.submitRequest(who, id);
  return id;
};
/** The store checks every line still waiting for the stock check ("buy" = not in stock, so it goes to the one approval). */
const checkAll = async (rid: number, result = "buy") => {
  for (const l of (await lines(rid)).filter((x) => x.status === "approved_stock_check")) await mr.stockCheck(await h.store(), l.id, { result });
};
/** Submitted and stock-checked as not in stock: every line waits for the approval to buy. */
const pending = async (ls: mr.LineIn[] = [L()], o: Record<string, unknown> = {}, who?: Awaited<ReturnType<typeof h.eng>>) => { who ??= await h.eng();
  const id = await submitted(ls, o, who);
  await checkAll(id);
  return id;
};
const approveAll = async (rid: number, who?: Awaited<ReturnType<typeof h.test>>) =>
  { who ??= await h.test(); return await mr.approve(who, rid, (await lines(rid)).filter((l) => l.status === "pending_approval").map((l) => ({ line_id: l.id, action: "approve" as const }))); };
const mankhool = async () => await h.company("AL MANKHOOL");
// Every email is written to mr_mail_log (SMTP is off in tests).
const lastMail = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const mailsSince = async (id: number, subject: string) =>
  (await all<any>("SELECT intended_to, subject FROM mr_mail_log WHERE id>? AND subject LIKE ? ORDER BY intended_to", id, subject)).map((m) => m.intended_to as string);

// ---------------------------------------------------------------- saveDraft
test("saveDraft: new draft keeps the header, numbers lines from 1 and drops fully blank rows", async () => {
  const rid = (await mr.saveDraft(await h.eng(), null, h.header({ notes: " Slab ", delivery_location: "Gate 2" }), [
    L(),
    { description: "", unit: "", qty: "", est_price: "" },
    L({ description: "Sand", unit: "ton", qty: "2.5", est_price: "40.75" }),
  ])).id!;
  const r = await req(rid);
  assert.equal(r.is_draft, 1);
  assert.equal(r.number, null);
  assert.equal(r.requested_by, await h.uid("engineer@demo.local"));
  assert.equal(r.notes, "Slab", "text is trimmed");
  assert.equal(r.required_by, `${daysFromToday(3)} 09:00`, "the T of a datetime-local is turned into a space");
  const ls = await lines(rid);
  assert.deepEqual(ls.map((l) => l.line_no), [1, 2]);
  assert.equal(ls[1].description, "Sand");
  assert.equal(ls[1].qty, 2.5);
  assert.equal(ls[1].est_price, 40.75);
  assert.ok(ls.every((l) => l.status === "draft"));
  assert.equal(await status(rid), "draft");
  const hist = await q.history("request", rid);
  assert.equal(hist.at(-1).action, "Draft created");
  assert.equal(hist.at(-1).note, "2 line(s)");
});

test("saveDraft: a draft with no lines at all can be saved", async () => {
  const rid = await draft([]);
  assert.equal((await lines(rid)).length, 0);
});

test("saveDraft: header rules (site of this company, active, required-by date AND time)", async () => {
  const otherSite = await h.site("JVC", await mankhool());
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ site_id: otherSite }), [L()]), /Choose a project, building or yard of this company/);
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ site_id: "abc" }), [L()]), /Choose a project/);
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ site_id: 999999 }), [L()]), /Choose a project/);
  await run("UPDATE mr_sites SET active=0 WHERE id=?", await h.site("AYL"));
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ site_id: await h.site("AYL") }), [L()]), /not active/);
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ required_by: "" }), [L()]), /Required by \(date and time\) is required/);
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ required_by: daysFromToday(3) }), [L()]), /Required by/, );
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ required_by: "20/12/2026 09:00" }), [L()]), /Required by/);
  await refuses(async () => await mr.saveDraft(await h.eng(), null, h.header({ required_by: null }), [L()]), /Required by/);
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_requests")), 0, "nothing saved on a refusal");
});

test("saveDraft: required-by with seconds is cut to minutes; space or T both accepted", async () => {
  const a = await draft([L()], { required_by: "2027-01-05 07:30:45" });
  assert.equal((await req(a)).required_by, "2027-01-05 07:30");
  const b = await draft([L()], { required_by: "2027-01-05T07:30" });
  assert.equal((await req(b)).required_by, "2027-01-05 07:30");
});

test("saveDraft: type tool / material (anything else is material); access checked is yes/no/blank", async () => {
  const LASER = L({ description: "Laser level", unit: "pcs", qty: 1 });
  assert.equal((await req(await draft([LASER], { type: "tool" }))).type, "tool");
  assert.equal((await line(await draft([LASER], { type: "tool" }), 1)).is_tool, 1);
  assert.equal((await req(await draft([LASER], { type: "material" }))).type, "material");
  assert.equal((await req(await draft([LASER], { type: "weird" }))).type, "material");
  assert.equal((await req(await draft([], { type: "tool" }))).type, "tool", "no lines: the chosen type is kept");
  assert.equal((await req(await draft([L()], { access_checked: "yes" }))).access_checked, "yes");
  assert.equal((await req(await draft([L()], { access_checked: "no" }))).access_checked, "no");
  assert.equal((await req(await draft([L()], { access_checked: "maybe" }))).access_checked, "");
});

test("saveDraft: a stock item decides its own kind (cement is never a tool, a vibrator always is)", async () => {
  const rid = await draft([L()], { type: "tool" });
  assert.equal((await line(rid, 1)).is_tool, 0);
  assert.equal((await req(rid)).type, "material", "the type follows what is really on it");
  const v = await draft([L({ description: "Concrete vibrator", unit: "pcs", qty: 1 })], { type: "material" });
  assert.equal((await line(v, 1)).is_tool, 1);
  assert.equal((await req(v)).type, "tool");
});

test("saveDraft: a Material + Tools request keeps each line's choice → type mixed", async () => {
  const rid = await draft([L(), L({ description: "Laser level", unit: "pcs", qty: 1, is_tool: "1" }), L({ description: "Sand", unit: "ton", is_tool: "0" })], { type: "mixed" });
  assert.deepEqual((await lines(rid)).map((l) => l.is_tool), [0, 1, 0]);
  assert.equal((await req(rid)).type, "mixed");
  const all1 = await draft([L({ description: "Laser level", unit: "pcs", qty: 1, is_tool: "1" })], { type: "mixed" });
  assert.equal((await req(all1)).type, "tool");
  const all0 = await draft([L({ description: "Sand", unit: "ton" })], { type: "mixed" });
  assert.equal((await req(all0)).type, "material");
  // is_tool on a line is ignored unless the request is mixed
  const m = await draft([L({ description: "Laser level", unit: "pcs", qty: 1, is_tool: "1" })], { type: "material" });
  assert.equal((await line(m, 1)).is_tool, 0);
});

test("saveDraft: line rules name the line number", async () => {
  const save = (ls: mr.LineIn[]) => async () => await mr.saveDraft(await h.eng(), null, h.header(), ls);
  await refuses(save([L(), L({ description: "" })]), /^Line 2: item description is required\.$/);
  await refuses(save([L({ description: "   " })]), /^Line 1: item description is required/);
  await refuses(save([L({ unit: "bucket" })]), /^Line 1: choose a unit\.$/);
  await refuses(save([L({ unit: "" })]), /Line 1: choose a unit/);
  for (const qty of [0, -1, "abc", "", "Infinity", null]) await refuses(save([L({ qty })]), /^Line 1: quantity must be above 0\.$/);
  for (const est_price of [-5, "x"]) await refuses(save([L({ est_price })]), /^Line 1: estimated unit price cannot be negative\.$/);
});

test("saveDraft: the requester gives no price; it is filled from the last LPO price of that item, else 0", async () => {
  const price = async (id: number) => (await one<any>("SELECT est_price FROM mr_request_lines WHERE request_id=?", id)).est_price;
  for (const est_price of ["", 0, undefined]) assert.equal(await price(await draft([L({ est_price: est_price as any })])), 0, "never bought: 0");
  const sup = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", h.madar));
  const hdr = { site_id: await h.site("JVC"), supplier_id: sup, payment_terms: "30 days", delivery_date: daysFromToday(5), contact_person: "x" };
  const po = (await mr.createPo(await h.coord(), hdr, [{ description: "Cement OPC 50kg", unit: "bag", qty: 5, unit_price: 21.5 }])).id!;
  await mr.decidePo(await h.buyer(), po, true, "");
  assert.equal(await price(await draft([L({ est_price: "" })])), 21.5, "last LPO price of the same item");
  assert.equal(await price(await draft([L({ est_price: 18 })])), 18, "a price that is given is kept");
  await mr.poTransition(await h.coord(), po, "cancelled");
  assert.equal(await price(await draft([L({ est_price: "" })])), 0, "a cancelled LPO is not a price");
});

test("saveDraft: “Your role” comes from the account (Users page position), not from the form", async () => {
  const role = async (id: number) => (await one<any>("SELECT requester_role FROM mr_requests WHERE id=?", id)).requester_role;
  const eng = await h.eng();
  await run("UPDATE users SET job_title='Site Engineer' WHERE id=?", eng.who.id);
  assert.equal(await role(await draft([L()], { requester_role: "CEO" })), "Site Engineer", "a typed role is ignored");
  await run("UPDATE users SET job_title=NULL WHERE id=?", eng.who.id);
  assert.equal(await role(await draft()), await q.positionOf(h.madar, eng.who.id), "no position: the person's roles in the company");
  // a manager editing someone else's draft keeps the requester's position
  await run("UPDATE users SET job_title='Foreman' WHERE id=?", eng.who.id);
  const id = await draft();
  await mr.saveDraft(await h.test(), id, h.header(), [L()]);
  assert.equal(await role(id), "Foreman");
  // setting the position: Owner/Admin only, logged
  await assert.rejects(async () => await mr.setUserTitle(eng, eng.who.id, "Boss"), /Only Owner\/Admin/);
  assert.equal((await mr.setUserTitle(await h.test(), eng.who.id, "  Senior Engineer ")).notice, `Position saved for ${eng.who.name}.`);
  assert.equal(await q.positionOf(h.madar, eng.who.id), "Senior Engineer");
});

test("saveDraft: decimals and numeric strings are accepted for quantity and price", async () => {
  const rid = await draft([L({ qty: "0.25", est_price: "0.01" }), L({ description: "Sand", unit: "m³", qty: 1e-3, est_price: "1e3" })]);
  assert.equal((await line(rid, 1)).qty, 0.25);
  assert.equal((await line(rid, 1)).est_price, 0.01);
  assert.equal((await line(rid, 2)).qty, 0.001);
  assert.equal((await line(rid, 2)).est_price, 1000);
});

test("saveDraft: shelf-life details are kept only when the line has expiry", async () => {
  const ex = { shelf_life: "12 months", storage_condition: "Shade", expiry_risk: "Low" };
  for (const yes of ["1", "true", "on", "yes"]) {
    const rid = await draft([L({ has_expiry: yes, ...ex })]);
    assert.equal((await line(rid, 1)).has_expiry, 1, yes);
    assert.equal((await line(rid, 1)).shelf_life, "12 months");
  }
  for (const no of ["0", "", "no", undefined]) {
    const rid = await draft([L({ has_expiry: no, ...ex })]);
    assert.equal((await line(rid, 1)).has_expiry, 0);
    assert.equal((await line(rid, 1)).shelf_life, "");
    assert.equal((await line(rid, 1)).storage_condition, "");
    assert.equal((await line(rid, 1)).expiry_risk, "");
  }
});

test("saveDraft: lines are matched to a stock item by name (any case, trimmed) and the same unit only", async () => {
  const cement = await h.item("Cement OPC 50kg");
  const rid = await draft([
    L({ description: "  cement opc 50KG  " }),
    L({ description: "Cement OPC 50kg", unit: "kg" }),
    L({ description: "Unknown thing" }),
  ]);
  assert.equal((await line(rid, 1)).item_id, cement);
  assert.equal((await line(rid, 2)).item_id, null, "different unit: no match");
  assert.equal((await line(rid, 3)).item_id, null);
  // hidden items are not matched
  await run("UPDATE mr_items SET hidden=1 WHERE id=?", cement);
  assert.equal((await line(await draft([L()]), 1)).item_id, null);
});

test("saveDraft: items of another company are never matched", async () => {
  const rid = (await mr.saveDraft(await h.ctx("engineer@demo.local", await mankhool()), null, h.header({ site_id: await h.site("JVC", await mankhool()) }), [L()])).id!;
  assert.equal((await q.getLines(rid))[0].item_id, null);
});

test("saveDraft (edit): replaces header and lines of the draft and logs it", async () => {
  const rid = await draft([L(), L({ description: "Sand", unit: "ton" })]);
  const r = await mr.saveDraft(await h.eng(), rid, h.header({ site_id: await h.site("AYL"), notes: "changed", type: "tool" }), [L({ description: "Laser level", unit: "pcs", qty: 3 })]);
  assert.equal(r.id, rid);
  assert.equal((await req(rid)).site_id, await h.site("AYL"));
  assert.equal((await req(rid)).notes, "changed");
  assert.equal((await req(rid)).type, "tool");
  const ls = await lines(rid);
  assert.equal(ls.length, 1);
  assert.equal(ls[0].line_no, 1);
  assert.equal(ls[0].qty, 3);
  assert.equal((await q.history("request", rid)).at(-1).action, "Draft saved");
});

test("saveDraft (edit): only the person who raised it or a manager", async () => {
  const rid = await draft();
  for (const who of [await h.store(), await h.acc(), await h.buyer()]) {
    await refuses(async () => await mr.saveDraft(who, rid, h.header(), [L({ qty: 2 })]), /Only the person who raised this draft, or a manager, can edit it/);
  }
  assert.equal((await line(rid, 1)).qty, 10, "unchanged");
  await mr.saveDraft(await h.coord(), rid, h.header(), [L({ qty: 2 })]);
  assert.equal((await line(rid, 1)).qty, 2);
  await mr.saveDraft(await h.test(), rid, h.header(), [L({ qty: 4 })]);
  assert.equal((await line(rid, 1)).qty, 4);
  assert.equal((await req(rid)).requested_by, await h.uid("engineer@demo.local"), "still raised by the engineer");
});

test("saveDraft (edit): a submitted request cannot be edited this way; another company's draft is not found", async () => {
  const rid = await submitted();
  await refuses(async () => await mr.saveDraft(await h.eng(), rid, h.header(), [L({ qty: 2 })]), /Only a draft can be edited this way/);
  const d = await draft();
  const mk = await h.ctx("engineer@demo.local", await mankhool());
  await refuses(async () => await mr.saveDraft(mk, d, h.header({ site_id: await h.site("JVC", await mankhool()) }), [L()]), /Request not found/);
});

test("saveDraft (edit): a refused line leaves the saved draft as it was", async () => {
  const rid = await draft([L(), L({ description: "Sand", unit: "ton" })]);
  await refuses(async () => await mr.saveDraft(await h.eng(), rid, h.header(), [L({ qty: 0 })]), /quantity/);
  assert.equal((await lines(rid)).length, 2);
});

// ---------------------------------------------------------------- submit + numbering
test("submitRequest: numbers MRF-[SITE]-[YEAR]-0001, sends every line straight to the stock check (no approval first)", async () => {
  const rid = await draft([L(), L({ description: "Sand", unit: "ton", qty: 4 })]);
  const r = await mr.submitRequest(await h.eng(), rid);
  const number = `MRF-JVC-${Y()}-0001`;
  assert.equal(r.id, rid);
  assert.match(r.notice!, new RegExp(`^Submitted as ${number}\\.`));
  assert.equal((await req(rid)).number, number);
  assert.equal((await req(rid)).is_draft, 0);
  assert.ok((await req(rid)).submitted_at);
  for (const l of await lines(rid)) {
    assert.equal(l.status, "approved_stock_check");
    assert.equal(l.approved_qty, l.qty, "the asked quantity goes to the stock check");
    assert.equal(l.approved_by, null, "nobody approved anything yet");
  }
  assert.equal(await status(rid), "approved_stock_check");
  assert.equal((await q.history("request", rid)).at(-1).action, "Submitted");
  assert.match((await q.history("request", rid)).at(-1).note, /2 line\(s\) sent to the store for a stock check/);
  assert.equal(q.requestRef(await req(rid)), number);
  assert.deepEqual(await q.approvableRequests(h.madar, (await h.test()).who), [], "nothing for the approver yet");
});

test("submitRequest: emails the site's store keepers and the coordinators to check stock; no approval email", async () => {
  await mr.saveSettings(await h.test(), { new_request_cc: "info@cc.example.org" });
  const m = await lastMail();
  const rid = await submitted();
  const number = (await req(rid)).number;
  assert.deepEqual(await mailsSince(m, `New request — check stock: ${number} (%`), ["coordinator@demo.local", "store@demo.local"]);
  assert.deepEqual(await mailsSince(m, `New request (for information): ${number}%`), ["info@cc.example.org"]);
  assert.deepEqual(await mailsSince(m, "%approv%"), [], "the approver is not asked before the stock check");
  // A store keeper of another site is not asked.
  await run("UPDATE mr_roles SET site_id=? WHERE company_id=? AND role='store_keeper'", await h.site("AYL"), h.madar);
  const m2 = await lastMail();
  await submitted();
  assert.deepEqual(await mailsSince(m2, "New request — check stock:%"), ["coordinator@demo.local"]);
});

test("numbering: one running number per site and year; each site starts at 0001", async () => {
  assert.equal((await req(await submitted())).number, `MRF-JVC-${Y()}-0001`);
  assert.equal((await req(await submitted())).number, `MRF-JVC-${Y()}-0002`);
  assert.equal((await req(await submitted([L()], { site_id: await h.site("AYL") }))).number, `MRF-AYL-${Y()}-0001`);
  assert.equal((await req(await submitted())).number, `MRF-JVC-${Y()}-0003`);
});

test("numbering: drafts get no number; the number is given only on submit, in submit order", async () => {
  const a = await draft();
  const b = await draft();
  assert.equal((await req(a)).number, null);
  assert.equal(q.requestRef(await req(a)), `Draft #${a}`);
  await mr.submitRequest(await h.eng(), b);
  await mr.submitRequest(await h.eng(), a);
  assert.equal((await req(b)).number, `MRF-JVC-${Y()}-0001`);
  assert.equal((await req(a)).number, `MRF-JVC-${Y()}-0002`);
});

test("numbering: shared across companies (same site code never repeats a number)", async () => {
  assert.equal((await req(await submitted())).number, `MRF-JVC-${Y()}-0001`);
  const mk = await h.ctx("engineer@demo.local", await mankhool());
  const id = (await mr.saveDraft(mk, null, h.header({ site_id: await h.site("JVC", await mankhool()) }), [L()])).id!;
  await mr.submitRequest(mk, id);
  assert.equal((await q.getRequest(id, await mankhool())).number, `MRF-JVC-${Y()}-0002`);
});

test("numbering: a deleted request's number is never reused", async () => {
  const a = await submitted();
  assert.equal((await req(a)).number, `MRF-JVC-${Y()}-0001`);
  await mr.deleteRequest(await h.eng(), a, "Duplicate");
  assert.equal((await req(await submitted())).number, `MRF-JVC-${Y()}-0002`);
});

test("nextNumber: 4-digit padding, grows past 9999", async () => {
  assert.equal(await mr.nextNumber("UT-X"), "UT-X-0001");
  assert.equal(await mr.nextNumber("UT-X"), "UT-X-0002");
  assert.equal(await mr.nextNumber("UT-Y"), "UT-Y-0001");
  await run("UPDATE mr_sequences SET value=9999 WHERE name='UT-X'");
  assert.equal(await mr.nextNumber("UT-X"), "UT-X-10000");
});

test("submitRequest: refusals (twice, someone else, empty, another company)", async () => {
  const rid = await draft();
  await refuses(async () => await mr.submitRequest(await h.store(), rid), /Only the person who raised this draft, or a manager, can submit it/);
  await refuses(async () => await mr.submitRequest(await h.acc(), rid), /Only the person who raised/);
  await refuses(async () => await mr.submitRequest(await h.ctx("engineer@demo.local", await mankhool()), rid), /Request not found/);
  await refuses(async () => await mr.submitRequest(await h.eng(), 999999), /Request not found/);
  assert.equal((await req(rid)).is_draft, 1);
  await mr.submitRequest(await h.eng(), rid);
  await refuses(async () => await mr.submitRequest(await h.eng(), rid), /already submitted/);
  const empty = await draft([]);
  await refuses(async () => await mr.submitRequest(await h.eng(), empty), /Add at least one line before submitting/);
  assert.equal((await req(empty)).is_draft, 1);
  // the refused submits used no numbers
  assert.equal((await req(await submitted())).number, `MRF-JVC-${Y()}-0002`);
});

test("submitRequest: a manager may submit someone else's draft (it stays theirs)", async () => {
  const rid = await draft();
  await mr.submitRequest(await h.coord(), rid);
  assert.equal((await req(rid)).is_draft, 0);
  assert.equal((await req(rid)).requested_by, await h.uid("engineer@demo.local"));
});

// ---------------------------------------------------------------- stock check → the one approval
test("flow: submit sends no approval email; the approver is emailed once, when the whole request is stock-checked", async () => {
  const rid = await submitted([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
  const m0 = 0;
  assert.deepEqual(await mailsSince(m0, "%approval to buy%"), [], "no approval before the stock check");
  const m1 = await lastMail();
  const first = await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "buy" });
  assert.equal((await line(rid, 1)).status, "pending_approval");
  assert.ok((await line(rid, 1)).stock_checked_at, "stock-checked lines are stamped");
  assert.doesNotMatch(first.notice!, /Stock check done/);
  assert.deepEqual(await mailsSince(m1, "%approval to buy%"), [], "line 2 is still waiting for the stock check");
  assert.equal(await status(rid), "approved_stock_check", "the least advanced line (still to check) sets the status");
  const second = await mr.stockCheck(await h.store(), (await line(rid, 2)).id, { result: "buy" });
  assert.match(second.notice!, /Stock check done: the items not in stock went to the approver\./);
  assert.deepEqual(await mailsSince(m1, "Low stock — approval to buy needed: MRF-JVC-%"), [h.TEST], "the request approver, once");
  assert.ok((await req(rid)).approval_sent_at, "the approval clock starts with the approval email");
  assert.equal(await status(rid), "pending_approval");
});

test("flow: everything in stock → ready to issue, no approval and no approval email", async () => {
  const rid = await submitted([L({ qty: 5 })]); // 120 bags of cement at JVC
  const m = await lastMail();
  const r = await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.equal((await line(rid, 1)).status, "in_stock");
  assert.equal((await line(rid, 1)).stock_qty, 5);
  assert.equal((await line(rid, 1)).approved_by, null, "nobody approved it");
  assert.match(r.notice!, /everything is in stock and ready to issue \(no approval needed\)/);
  assert.deepEqual(await mailsSince(m, "%approval%"), []);
  assert.equal(await status(rid), "in_stock");
  assert.deepEqual((await q.approvableRequests(h.madar, (await h.test()).who)).map((x) => x.id), []);
});

test("flow: part in stock → the line keeps what is free, a new line for the rest waits for the approval", async () => {
  const rid = await submitted([L({ qty: 150 })]); // 120 free
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" });
  assert.deepEqual([(await line(rid, 1)).status, (await line(rid, 1)).qty, (await line(rid, 1)).stock_qty], ["in_stock", 120, 120]);
  assert.deepEqual([(await line(rid, 2)).status, (await line(rid, 2)).qty, (await line(rid, 2)).approved_qty, (await line(rid, 2)).parent_line_id], ["pending_approval", 30, 30, (await line(rid, 1)).id]);
  assert.equal(await status(rid), "pending_approval");
  // Only the split line is approved: the in-stock part needs no approval.
  const r = await approveAll(rid);
  assert.match(r.notice!, /^1 line\(s\) decided\./);
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["in_stock", "to_buy"]);
});

// ---------------------------------------------------------------- approval (only what has to be bought)
test("approve: all lines → Approved – raise LPO (to_buy), approved qty = asked, stamped with the approver; next = the LPO", async () => {
  const rid = await pending([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
  const r = await approveAll(rid);
  assert.match(r.notice!, /^2 line\(s\) decided\. Next: raise the LPO\./);
  assert.equal(r.next, `po:${await h.site("JVC")}`, "Test can raise POs, so goes straight to a new LPO for the site");
  for (const l of await lines(rid)) {
    assert.equal(l.status, "to_buy");
    assert.equal(l.approved_qty, l.qty);
    assert.equal(l.approved_by, await h.uid(h.TEST));
    assert.ok(l.approved_at);
    assert.ok(l.to_buy_at, "the 'no PO yet' clock starts");
    assert.equal(l.reject_reason, null);
  }
  assert.equal(await status(rid), "to_buy");
  const acts = (await q.history("request", rid)).map((x) => x.action);
  assert.ok(acts.includes("Line 1 approved to buy 10"));
});

test("approve: emails the decision to the requester and “raise LPO” to the coordinators", async () => {
  const rid = await pending([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
  const m = await lastMail();
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }, { line_id: (await line(rid, 2)).id, action: "reject", reason: "No" }]);
  assert.deepEqual(await mailsSince(m, "Partly approved: MRF-JVC-%"), ["engineer@demo.local"]);
  assert.deepEqual(await mailsSince(m, "Approved to buy — raise LPO: MRF-JVC-%"), ["coordinator@demo.local"]);
  // With no coordinator email, the request approvers are told to raise it.
  await run("DELETE FROM mr_roles WHERE company_id=? AND role='coordinator'", h.madar);
  const rid2 = await pending();
  const m2 = await lastMail();
  await mr.approve(await h.test(), rid2, [{ line_id: (await line(rid2, 1)).id, action: "approve" }]);
  assert.deepEqual(await mailsSince(m2, "Approved to buy — raise LPO:%"), [h.TEST]);
  // All rejected: the requester hears it, nobody is asked to raise an LPO.
  const rid3 = await pending();
  const m3 = await lastMail();
  await mr.approve(await h.test(), rid3, [{ line_id: (await line(rid3, 1)).id, action: "reject" }]);
  assert.deepEqual(await mailsSince(m3, "Rejected: MRF-JVC-%"), ["engineer@demo.local"]);
  assert.deepEqual(await mailsSince(m3, "Approved to buy%"), []);
});

test("approve: only lines waiting for approval — not before the stock check, not lines in stock", async () => {
  const rid = await submitted([L({ qty: 5 }), L({ description: "Sand", unit: "ton", qty: 2 })]);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /^Line 1 is not pending approval\.$/);
  await mr.stockCheck(await h.store(), (await line(rid, 1)).id, { result: "auto" }); // in stock
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /^Line 1 is not pending approval\.$/);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "reject" }]), /Line 1 is not pending approval/);
  assert.equal((await line(rid, 1)).status, "in_stock");
});

test("approve: less than asked (decimals too) is logged as “Approved to buy X of Y”; blank qty = full", async () => {
  const rid = await pending([L(), L({ description: "Sand", unit: "ton", qty: 3 })]);
  await mr.approve(await h.test(), rid, [
    { line_id: (await line(rid, 1)).id, action: "approve", qty: "2.5" },
    { line_id: (await line(rid, 2)).id, action: "approve", qty: "" },
  ]);
  assert.equal((await line(rid, 1)).approved_qty, 2.5);
  assert.equal((await line(rid, 1)).qty, 10, "asked quantity is kept");
  assert.equal((await line(rid, 2)).approved_qty, 3);
  const acts = (await q.history("request", rid)).map((x) => x.action);
  assert.ok(acts.includes("Line 1 approved to buy 2.5 of 10"));
  assert.ok(acts.includes("Line 2 approved to buy 3"));
});

test("approve: exactly the asked quantity is allowed", async () => {
  const rid = await pending();
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve", qty: 10 }]);
  assert.equal((await line(rid, 1)).approved_qty, 10);
  assert.equal((await line(rid, 1)).status, "to_buy");
});

test("approve: quantity must be above 0 and never more than asked", async () => {
  const rid = await pending();
  const id = (await line(rid, 1)).id;
  for (const qty of [0, -1, "abc", "-0.001"]) await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: id, action: "approve", qty }]), /^Line 1: approved quantity must be above 0\.$/);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: id, action: "approve", qty: 10.001 }]), /^Line 1: you may approve less than asked, never more \(asked 10\)\.$/);
  assert.equal((await line(rid, 1)).status, "pending_approval");
});

test("approve: one bad decision refuses the whole step (no line is half-decided)", async () => {
  const rid = await pending([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
  await refuses(async () => await mr.approve(await h.test(), rid, [
    { line_id: (await line(rid, 1)).id, action: "approve" },
    { line_id: (await line(rid, 2)).id, action: "approve", qty: 5 },
  ]), /never more/);
  assert.ok((await lines(rid)).every((l) => l.status === "pending_approval"));
});

test("approve: reject keeps the reason (optional); all rejected → request Rejected", async () => {
  const rid = await pending([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
  const r = await mr.approve(await h.test(), rid, [
    { line_id: (await line(rid, 1)).id, action: "reject", reason: "  Too much  " },
    { line_id: (await line(rid, 2)).id, action: "reject" },
  ]);
  assert.equal((await line(rid, 1)).status, "rejected");
  assert.equal((await line(rid, 1)).reject_reason, "Too much");
  assert.equal((await line(rid, 2)).reject_reason, null);
  assert.equal((await line(rid, 1)).approved_by, await h.uid(h.TEST));
  assert.equal(await status(rid), "rejected");
  assert.equal(r.next, "", "nothing approved: no next step");
  assert.doesNotMatch(r.notice!, /raise the LPO/);
});

test("approve: deciding some lines leaves the request pending; the rest can be decided later, once each", async () => {
  const rid = await pending([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }, { line_id: (await line(rid, 2)).id, action: "skip" }]);
  assert.equal((await line(rid, 2)).status, "pending_approval");
  assert.equal(await status(rid), "pending_approval", "least advanced open line sets the status");
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /^Line 1 is not pending approval\.$/);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "reject" }]), /Line 1 is not pending approval/);
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "reject", reason: "No" }]);
  assert.equal(await status(rid), "to_buy", "rejected lines do not hold the request back");
});

test("approve: nothing chosen, or a line of another request, is refused", async () => {
  const rid = await pending();
  const other = await pending();
  await refuses(async () => await mr.approve(await h.test(), rid, []), /Choose approve or reject for at least one line/);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "skip" }]), /Choose approve or reject/);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(other, 1)).id, action: "approve" }]), /That line is not on this request/);
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: 999999, action: "approve" }]), /not on this request/);
});

test("approve: a line id given as a string is accepted", async () => {
  const rid = await pending();
  await mr.approve(await h.test(), rid, [{ line_id: String((await line(rid, 1)).id) as unknown as number, action: "approve" }]);
  assert.equal((await line(rid, 1)).status, "to_buy");
});

test("approve: only the Request approver role (coordinator, store, buyer, accounts, requester cannot)", async () => {
  const rid = await pending();
  const d = [{ line_id: (await line(rid, 1)).id, action: "approve" as const }];
  for (const who of [await h.eng(), await h.store(), await h.coord(), await h.buyer(), await h.acc()]) {
    await refuses(async () => await mr.approve(who, rid, d), /Only someone with the Request approver role can approve/);
  }
  assert.equal((await line(rid, 1)).status, "pending_approval");
});

test("approve: a draft cannot be approved; another company's request is not found", async () => {
  const rid = await draft();
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /A draft cannot be approved/);
  const sub = await pending();
  await refuses(async () => await mr.approve(await h.ctx(h.TEST, await mankhool()), sub, [{ line_id: (await line(sub, 1)).id, action: "approve" }]), /Request not found/);
});

test("approve: nobody approves their own request unless Settings allows it", async () => {
  const rid = await pending([L()], {}, await h.test());
  await refuses(async () => await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /You cannot approve a request you raised/);
  await mr.saveSettings(await h.test(), { allow_self_approve: "1" });
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]);
  assert.equal((await line(rid, 1)).status, "to_buy");
});

test("approve: a plain request approver (not Owner/Admin) also goes straight to the LPO", async () => {
  const uid = (await mr.createUser(await h.test(), { name: "Approver Two", email: "approver2@demo.local", password: "secret12", phone: "0501234567" })).id!;
  await mr.addRole(await h.test(), uid, "request_approver");
  const rid = await pending([L()], { site_id: await h.site("AYL") });
  const r = await mr.approve(await h.ctx("approver2@demo.local"), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]);
  assert.equal(r.next, `po:${await h.site("AYL")}`, "a request approver can raise POs");
  assert.equal((await line(rid, 1)).approved_by, uid);
});

test("approve via email: the channel is noted in the history", async () => {
  const rid = await pending();
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }], "email link");
  // The approval itself (the agent's supplier advice comes after it).
  assert.match((await q.history("request", rid)).filter((x: any) => !/^Supplier advice/.test(x.action)).at(-1).note, /\(by email link\)/);
});

test("approve: tool/equipment at or over the AED limit needs the purchase approver", async () => {
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  const big = await pending([L({ description: "Generator", unit: "pcs", qty: 2, est_price: 500 })], { type: "tool" }); // 1000 = limit
  const d = async () => [{ line_id: (await line(big, 1)).id, action: "approve" as const }];
  await refuses(async () => await mr.approve(await h.test(), big, await d()), /Tool\/equipment worth AED 1,000\.00 or more needs the purchase approver's approval/);
  const r = await mr.approve(await h.buyer(), big, await d());
  assert.equal((await line(big, 1)).status, "to_buy");
  assert.equal(r.next, `po:${await h.site("JVC")}`, "the purchase approver can raise POs too");
  // under the limit: the request approver decides, the purchase approver cannot
  const small = await pending([L({ description: "Drill", unit: "pcs", qty: 1, est_price: 999.99 })], { type: "tool" });
  await refuses(async () => await mr.approve(await h.buyer(), small, [{ line_id: (await line(small, 1)).id, action: "approve" }]), /Request approver role/);
  await mr.approve(await h.test(), small, [{ line_id: (await line(small, 1)).id, action: "approve" }]);
  // materials never need it, whatever their value
  const mat = await pending([L({ qty: 1000, est_price: 1000 })]);
  await mr.approve(await h.test(), mat, [{ line_id: (await line(mat, 1)).id, action: "approve" }]);
});

test("approve: the approval email for a big tool goes to the purchase approver", async () => {
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  const m = await lastMail();
  await pending([L({ description: "Generator", unit: "pcs", qty: 2, est_price: 500 })], { type: "tool" });
  assert.deepEqual(await mailsSince(m, "Low stock — approval to buy needed:%"), ["purchase@demo.local"]);
});

test("approve: tool limit ignores rejected lines; limit 0 is off", async () => {
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  const rid = await pending([L({ description: "Generator", unit: "pcs", qty: 1, est_price: 600 }), L({ description: "Pump", unit: "pcs", qty: 1, est_price: 600 })], { type: "tool" });
  await mr.approve(await h.buyer(), rid, [{ line_id: (await line(rid, 1)).id, action: "reject", reason: "Hire instead" }]);
  // 600 left, under the limit: back to the request approver
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "approve" }]);
  assert.equal((await line(rid, 2)).status, "to_buy");
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "0" });
  const big = await pending([L({ description: "Crane", unit: "pcs", qty: 1, est_price: 1e6 })], { type: "tool" });
  await mr.approve(await h.test(), big, [{ line_id: (await line(big, 1)).id, action: "approve" }]);
});

test("approve: tools found in stock do not count toward the tool limit (only what is bought needs the approval)", async () => {
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  // 2 concrete vibrators are in stock at JVC: AED 1,200 of tools that need no approval; the AED 100 drill must be bought.
  const rid = await submitted([L({ description: "Concrete vibrator", unit: "pcs", qty: 2, est_price: 600 }), L({ description: "Drill", unit: "pcs", qty: 1, est_price: 100 })], { type: "tool" });
  await checkAll(rid, "auto");
  assert.deepEqual((await lines(rid)).map((l) => l.status), ["in_stock", "pending_approval"]);
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "approve" }]);
  assert.equal((await line(rid, 2)).status, "to_buy");
});

test("approve: with no purchase approver in the company, the request approver decides big tools", async () => {
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "100" });
  await run("DELETE FROM mr_roles WHERE company_id=? AND role='purchase_approver'", h.madar);
  const rid = await pending([L({ description: "Generator", unit: "pcs", qty: 1, est_price: 500 })], { type: "tool" });
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]);
  assert.equal((await line(rid, 1)).status, "to_buy");
});

// ---------------------------------------------------------------- request status
test("requestStatus: draft, closed, rejected, cancelled, ready to close, least advanced open line", () => {
  const S = q.requestStatus;
  assert.equal(S({ is_draft: 1 }, [{ status: "draft" }]), "draft");
  assert.equal(S({ is_draft: 0, closed_at: "x" }, [{ status: "in_stock" }]), "closed", "closed wins over open lines");
  assert.equal(S({ is_draft: 0 }, [{ status: "rejected" }, { status: "rejected" }]), "rejected");
  assert.equal(S({ is_draft: 0 }, [{ status: "rejected" }, { status: "cancelled" }]), "cancelled");
  assert.equal(S({ is_draft: 0 }, [{ status: "issued" }, { status: "rejected" }]), "ready_to_close");
  assert.equal(S({ is_draft: 0 }, [{ status: "issued" }, { status: "returned" }, { status: "cancelled" }]), "ready_to_close");
  assert.equal(S({ is_draft: 0 }, [{ status: "kept_in_store" }, { status: "issued" }]), "ready_to_close", "kept in store is final");
  assert.equal(S({ is_draft: 0 }, [{ status: "in_stock" }, { status: "to_buy" }]), "to_buy");
  assert.equal(S({ is_draft: 0 }, [{ status: "issued" }, { status: "in_stock" }]), "in_stock");
  assert.equal(S({ is_draft: 0 }, [{ status: "issued" }, { status: "tools_out" }]), "tools_out");
  assert.equal(S({ is_draft: 0 }, [{ status: "delivered" }, { status: "pending_approval" }]), "pending_approval");
  assert.equal(S({ is_draft: 0 }, [{ status: "pending_approval" }, { status: "approved_stock_check" }]), "approved_stock_check", "the stock check comes before the approval");
  assert.equal(S({ is_draft: 0 }, [{ status: "po_raised" }, { status: "partially_delivered" }]), "po_raised");
});

test("requestStatus over the real flow: submit → stock check → approve part → reject rest", async () => {
  const rid = await submitted([L(), L({ description: "Sand", unit: "ton", qty: 2 })]);
  assert.equal(await status(rid), "approved_stock_check");
  await checkAll(rid);
  assert.equal(await status(rid), "pending_approval");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve", qty: 4 }]);
  assert.equal(await status(rid), "pending_approval");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 2)).id, action: "reject" }]);
  assert.equal(await status(rid), "to_buy");
  const row = await one<any>("SELECT COUNT(*) c FROM mr_history WHERE entity='request' AND entity_id=?", rid);
  assert.ok(Number(row!.c) >= 5);
  assert.ok((await all("SELECT * FROM mr_request_lines WHERE request_id=?", rid)).length === 2);
});

test("approve: on a Material + Tools request only the tool lines count toward the tool limit", async () => {
  await mr.saveSettings(await h.test(), { tool_approval_threshold: "1000" });
  const rid = await pending([L({ qty: 100, est_price: 100 }), L({ description: "Laser level", unit: "pcs", qty: 1, est_price: 500, is_tool: "1" })], { type: "mixed" });
  assert.equal((await req(rid)).type, "mixed");
  await mr.approve(await h.test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }, { line_id: (await line(rid, 2)).id, action: "approve" }]);
  const big = await pending([L(), L({ description: "Generator", unit: "pcs", qty: 1, est_price: 1000, is_tool: "1" })], { type: "mixed" });
  await refuses(async () => await mr.approve(await h.test(), big, [{ line_id: (await line(big, 1)).id, action: "approve" }]), /needs the purchase approver's approval/);
  await mr.approve(await h.buyer(), big, [{ line_id: (await line(big, 1)).id, action: "approve" }]);
});
