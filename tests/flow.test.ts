// End-to-end test of the whole Procurement flow against the rules layer (lib/mr.ts),
// on a fresh throwaway MySQL database (server from MR_TEST_DATABASE_URL or .env.test.local). Run: npm run test:flow
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mr-test-"));
process.env.MR_DATA_DIR = dir;
process.env.MR_IMPORT_SQLITE = "0";
delete process.env.SMTP_HOST;
delete process.env.DATABASE_URL;
process.env.MR_AGENTS_DEFAULT = "0"; // this flow does every step by hand
const serverUrl = process.env.MR_TEST_DATABASE_URL ||
  (fs.readFileSync(path.join(process.cwd(), ".env.test.local"), "utf8").split(/\r?\n/).find((l) => l.startsWith("MR_TEST_DATABASE_URL=")) || "").slice("MR_TEST_DATABASE_URL=".length).trim();
if (!serverUrl) throw new Error("Set MR_TEST_DATABASE_URL (mysql://user:pass@127.0.0.1:3306) or put it in .env.test.local");
const server = new URL(serverUrl);
Object.assign(process.env, {
  DB_HOST: server.hostname, DB_PORT: server.port || "3306", DB_USER: decodeURIComponent(server.username), DB_PASSWORD: decodeURIComponent(server.password),
  DB_NAME: `mr_t_flow_${process.pid}`,
});
async function adminQuery(sql: string) {
  const mysql = (await import("mysql2/promise")).default;
  const c = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD });
  try { await c.query(sql); } finally { await c.end(); }
}

let passed = 0;
async function step(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (e: any) {
    console.error(`  \u2717 ${name}\n    ${e?.stack || e}`);
    await finish();
    process.exit(1);
  }
}
async function refuses(fn: () => unknown, re: RegExp) {
  await assert.rejects(async () => { await fn(); }, (e: any) => {
    assert.match(String(e.message), re);
    return true;
  });
}

async function finish() {
  const { closeDb } = await import("../lib/db");
  await closeDb();
  await adminQuery(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``).catch(() => {});
}

async function main() {
  await adminQuery(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``);
  await adminQuery(`CREATE DATABASE \`${process.env.DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);
  const { all, one, run, val, checkPassword } = await import("../lib/db");
  const mr = await import("../lib/mr");
  const q = await import("../lib/queries");
  const mail = await import("../lib/mail");
  const rep = await import("../lib/report");
  const sup = await import("../lib/suppliers");
  const forms = await import("../lib/forms");
  const notify = await import("../lib/notify");
  const await_recv = await import("../lib/receiving");
  const { year, daysFromToday } = await import("../lib/time");

  const Y = year();
  const uid = async (email: string) => Number(await val("SELECT id FROM users WHERE email=?", email));
  const madar = Number(await val("SELECT id FROM companies WHERE name='Madar Alwadi'"));
  const mankhool = Number(await val("SELECT id FROM companies WHERE name='AL MANKHOOL'"));
  const ctx = async (email: string, cid = madar): Promise<import("../lib/queries").Ctx> => ({ cid, who: (await q.loadWho(await uid(email), cid))! });
  const T = "shahariyaschatheri10@gmail.com";
  const test = async () => await ctx(T);
  const eng = async () => await ctx("engineer@demo.local");
  const store = async () => await ctx("store@demo.local");
  const coord = async () => await ctx("coordinator@demo.local");
  const buyer = async () => await ctx("purchase@demo.local");
  const acc = async () => await ctx("accounts@demo.local");
  const site = async (code: string, cid = madar) => Number(await val("SELECT id FROM mr_sites WHERE company_id=? AND code=?", cid, code));
  const item = async (name: string) => Number(await val("SELECT id FROM mr_items WHERE company_id=? AND name=?", madar, name));
  const lines = async (rid: number) => await q.getLines(rid);
  const line = async (rid: number, no: number) => (await lines(rid)).find((l) => l.line_no === no)!;
  const status = async (rid: number) => q.requestStatus(await q.getRequest(rid, madar), await lines(rid));
  const JVC = await site("JVC");
  const header = (o: Record<string, unknown> = {}) => ({ site_id: JVC, type: "material", required_by: `${daysFromToday(3)}T09:00`, delivery_location: "Gate 2", ...o });

  console.log("\nSeed and sign-in");
  await step("seed: Test account, 3 companies, 4 stores each, demo users", async () => {
    const u = (await one<any>("SELECT * FROM users WHERE email=?", T))!;
    assert.equal(u.name, "Test");
    assert.ok(checkPassword("test@1234", u.password_hash));
    assert.equal((await q.companies()).length, 3);
    assert.equal((await q.sites(madar)).length, 4);
    assert.equal((await q.sites(mankhool)).length, 4);
  });

  console.log("\nRaising a request (MRF)");
  let rid = 0;
  await step("draft validation: required-by and line rules", async () => {
    await refuses(async () => await mr.saveDraft(await eng(), null, header({ required_by: "" }), []), /Required by/);
    await refuses(async () => await mr.saveDraft(await eng(), null, header(), [{ description: "Sand", unit: "bag", qty: 0, est_price: 5 }]), /quantity must be above 0/);
    await refuses(async () => await mr.saveDraft(await eng(), null, header(), [{ description: "Sand", unit: "bag", qty: 2, est_price: -1 }]), /price cannot be negative/);
    await refuses(async () => await mr.saveDraft(await eng(), null, header(), [{ description: "Sand", unit: "crate", qty: 2, est_price: 3 }]), /unit/);
  });
  await step("engineer saves a draft with 3 lines; lines are matched to stock items", async () => {
    rid = (await mr.saveDraft(await eng(), null, header({ notes: "Ground floor slab" }), [
      { description: "Cement OPC 50kg", unit: "bag", qty: 50, est_price: 18, location_of_use: "GF slab", purpose: "Slab" },
      { description: "steel rebar 12mm", unit: "ton", qty: 8, est_price: 2600, location_of_use: "GF", purpose: "Columns" },
      { description: "Bitumen primer", unit: "pail", qty: 22, est_price: 30, has_expiry: "1", shelf_life: "12 months", storage_condition: "Shade", expiry_risk: "Low" },
    ])).id!;
    assert.equal(await status(rid), "draft");
    assert.equal((await line(rid, 1)).item_id, await item("Cement OPC 50kg"));
    assert.equal((await line(rid, 2)).item_id, await item("Steel rebar 12mm"), "matched case-insensitively");
    assert.equal((await line(rid, 3)).item_id, null);
  });
  await step("only the requester or a manager can edit/submit a draft", async () => {
    await refuses(async () => await mr.submitRequest(await store(), rid), /Only the person who raised/);
    await refuses(async () => await mr.submitRequest(await acc(), rid), /Only the person who raised/);
  });
  await step("empty draft cannot be submitted", async () => {
    const empty = (await mr.saveDraft(await eng(), null, header(), [])).id!;
    await refuses(async () => await mr.submitRequest(await eng(), empty), /at least one line/);
    await mr.deleteRequest(await eng(), empty, "");
  });
  await step(`submit numbers it MRF-JVC-${Y}-0001 and sends every line to the stock check: no approval yet, no approval email`, async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.submitRequest(await eng(), rid);
    assert.match(r.notice!, new RegExp(`MRF-JVC-${Y}-0001`));
    assert.equal((await q.getRequest(rid, madar)).number, `MRF-JVC-${Y}-0001`);
    assert.equal(await status(rid), "approved_stock_check");
    assert.ok((await lines(rid)).every((l) => l.status === "approved_stock_check" && Number(l.approved_qty) === Number(l.qty) && l.approved_by == null), "Waiting for stock check, nothing approved");
    assert.equal((await q.getRequest(rid, madar)).approval_sent_at, null, "the approval clock has not started");
    const mails = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
    assert.deepEqual(mails.map((m) => m.intended_to), ["store@demo.local", "coordinator@demo.local"], "the store keeper and the coordinator check stock first");
    assert.ok(mails.every((m) => new RegExp(`^New request — check stock: MRF-JVC-${Y}-0001`).test(m.subject)));
    assert.ok(!mails.some((m) => /approv/i.test(m.subject) || m.intended_to === T), "no approval email at submit");
    assert.match(mails[0].html, /#stock-check/);
    assert.doesNotMatch(mails[0].html, /\/email\/request\?t=/, "no approve buttons");
    assert.match(r.notice!, /Not sent to Store Keeper \(demo\), Coordinator \(demo\): not a real email address/);
  });

  console.log("\nStock check (first, before any approval)");
  const cement = () => item("Cement OPC 50kg");
  await step("only the store keeper of the site (or a manager) checks stock; nothing can be approved before it", async () => {
    await refuses(async () => await mr.stockCheck(await eng(), (await line(rid, 1)).id, { result: "auto" }), /store keeper/);
    await refuses(async () => await mr.approve(await test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /not pending approval/);
  });
  await step("cement: enough free stock (120) → In Stock – ready to issue, no approval; nobody emailed while lines still wait", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.stockCheck(await store(), (await line(rid, 1)).id, { result: "auto" });
    assert.match(r.notice!, /In Stock – ready to issue/);
    assert.equal((await line(rid, 1)).status, "in_stock");
    assert.equal((await line(rid, 1)).stock_qty, 50);
    assert.equal((await line(rid, 1)).approved_by, null, "in stock: never approved");
    assert.equal(await q.freeStock(await cement(), JVC), 70);
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>?", before)), 0);
    await refuses(async () => await mr.stockCheck(await store(), (await line(rid, 1)).id, { result: "auto" }), /not waiting for a stock check/);
  });

  console.log("\nAmendments");
  await step("changing only purpose keeps the stock check; reason required; only the requester or a manager", async () => {
    await refuses(async () => await mr.amendLine(await eng(), (await line(rid, 1)).id, { purpose: "Slab + stairs" }, ""), /reason/);
    await refuses(async () => await mr.amendLine(await store(), (await line(rid, 1)).id, { purpose: "Slab + stairs" }, "x"), /Only the requester or a manager/);
    const r = await mr.amendLine(await eng(), (await line(rid, 1)).id, { purpose: "Slab + stairs" }, "Also stairs");
    assert.match(r.notice!, /stock check and approval kept/);
    assert.equal((await line(rid, 1)).status, "in_stock");
  });
  await step("changing quantity sends the line back to the stock check (its stock is freed), logs old/new, the store is asked again", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.amendLine(await eng(), (await line(rid, 1)).id, { qty: 40 }, "Recounted");
    assert.match(r.notice!, /new stock check/);
    const l = await line(rid, 1);
    assert.equal(l.status, "approved_stock_check");
    assert.equal(l.approved_qty, 40);
    assert.equal(l.stock_qty, null);
    assert.equal(l.stock_checked_at, null);
    assert.equal(await q.freeStock(await cement(), JVC), 120, "the 50 it held are free again");
    const h = (await all<any>("SELECT * FROM mr_history WHERE entity='request' AND entity_id=? AND field='qty'", rid))[0];
    assert.equal(h.old_value, "50");
    assert.equal(h.new_value, "40");
    assert.equal(await status(rid), "approved_stock_check");
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
    assert.deepEqual(m.map((x) => x.intended_to), ["store@demo.local", "coordinator@demo.local"]);
    assert.ok(m.every((x) => /^Amended — check stock again/.test(x.subject)));
  });
  await step("cement checked again → In Stock 40 (free 80)", async () => {
    await mr.stockCheck(await store(), (await line(rid, 1)).id, { result: "auto" });
    assert.equal((await line(rid, 1)).status, "in_stock");
    assert.equal((await line(rid, 1)).stock_qty, 40);
    assert.equal(await q.freeStock(await cement(), JVC), 80);
  });
  await step("rebar: “In stock” refused when free stock is short", async () => {
    await refuses(async () => await mr.stockCheck(await store(), (await line(rid, 2)).id, { result: "in_stock" }), /Not enough free stock/);
  });
  await step("rebar: part in stock (5 of 8) → line splits: 5 In Stock + new line 3 waiting for approval to buy; still no approval email", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.stockCheck(await store(), (await line(rid, 2)).id, { result: "auto" });
    assert.match(r.notice!, /Split/);
    assert.equal((await line(rid, 2)).status, "in_stock");
    assert.equal((await line(rid, 2)).stock_qty, 5);
    assert.equal((await line(rid, 2)).qty, 5);
    const nl = await line(rid, 4);
    assert.equal(nl.status, "pending_approval");
    assert.equal(nl.qty, 3);
    assert.equal(nl.approved_qty, 3);
    assert.equal(nl.parent_line_id, (await line(rid, 2)).id);
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>?", before)), 0, "line 3 is still waiting: no approval email yet");
  });
  await step("primer (last line): not linked → waiting approval; ONE approval email to the request approver (not the requester)", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.stockCheck(await store(), (await line(rid, 3)).id, { result: "auto" });
    assert.equal((await line(rid, 3)).status, "pending_approval");
    assert.match(r.notice!, /Stock check done: the items not in stock went to the approver/);
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
    assert.deepEqual(m.map((x) => x.intended_to), [T]);
    assert.match(m[0].subject, new RegExp(`^Low stock — approval to buy needed: MRF-JVC-${Y}-0001`));
    assert.match(m[0].html, /\/email\/request\?t=/);
    assert.match(m[0].html, /Bitumen primer/);
    assert.ok((await q.getRequest(rid, madar)).approval_sent_at, "the approval clock starts with this email");
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE subject LIKE ?", `%approval%MRF-JVC-${Y}-0001 %`)), 1, "one approval email for the whole request");
    assert.equal(await status(rid), "pending_approval", "request shows its least advanced open line");
  });

  console.log("\nApproval (the only one, for what is not in stock)");
  await step("someone without the Request approver role cannot approve (Admin alone is not enough)", async () => {
    await refuses(async () => await mr.approve(await coord(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve" }]), /Request approver role/);
    await run("INSERT INTO users (name,email,password_hash,is_admin,created_at) VALUES ('Admin only','admin@demo.local','x',1,'2026-01-01')");
    await refuses(async () => await mr.approve(await ctx("admin@demo.local"), rid, [{ line_id: (await line(rid, 3)).id, action: "approve" }]), /Request approver role/);
  });
  await step("in-stock lines never need approval: approving one is refused, it stays ready to issue", async () => {
    await refuses(async () => await mr.approve(await test(), rid, [{ line_id: (await line(rid, 1)).id, action: "approve" }]), /Line 1 is not pending approval/);
    await refuses(async () => await mr.approve(await test(), rid, [{ line_id: (await line(rid, 2)).id, action: "reject", reason: "x" }]), /Line 2 is not pending approval/);
    assert.deepEqual([(await line(rid, 1)).status, (await line(rid, 2)).status], ["in_stock", "in_stock"]);
  });
  await step("never more than asked, never 0", async () => {
    await refuses(async () => await mr.approve(await test(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve", qty: 23 }]), /never more/);
    await refuses(async () => await mr.approve(await test(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve", qty: 0 }]), /above 0/);
  });
  await step("approver approves the rebar still to buy → Approved – raise LPO; requester + coordinator emailed (store not asked again)", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.approve(await test(), rid, [{ line_id: (await line(rid, 4)).id, action: "approve" }]);
    assert.equal((await line(rid, 4)).status, "to_buy");
    assert.equal((await line(rid, 3)).status, "pending_approval", "the other line still waits");
    assert.equal(r.next, `po:${JVC}`, "Test is an admin, so is taken straight to the LPO");
    assert.match(r.notice!, /Next: raise the LPO/);
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
    assert.deepEqual(m.map((x) => x.intended_to).sort(), ["coordinator@demo.local", "engineer@demo.local"]);
    assert.match(m.find((x) => x.intended_to === "coordinator@demo.local").subject, /^Approved to buy — raise LPO/);
    assert.match(m.find((x) => x.intended_to === "engineer@demo.local").subject, /^Approved:/);
  });
  await step("part approval is logged as “Approved to buy X of Y”", async () => {
    await mr.approve(await test(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve", qty: 20 }]);
    assert.equal((await line(rid, 3)).status, "to_buy");
    assert.equal((await line(rid, 3)).approved_qty, 20);
    assert.ok((await all<any>("SELECT action FROM mr_history WHERE entity_id=? AND entity='request'", rid)).some((h) => /approved to buy 20 of 22/.test(h.action)));
    await refuses(async () => await mr.approve(await test(), rid, [{ line_id: (await line(rid, 3)).id, action: "approve" }]), /not pending approval/);
  });
  await step("page access: Owner/Admin opens everything; others only ticked pages; roles tick their pages", async () => {
    assert.ok(q.canPage((await test()).who, "settings") && q.canPage((await test()).who, "outbox"), "admin: every page");
    assert.deepEqual((await eng()).who.pages, ["new_request"], "engineer (no roles): My Requests and Raise requests (kept from before the tick box)");
    { const sw = (await store()).who; assert.ok(["receiving", "issue", "stock"].every((p) => sw.pages.includes(p)) && !sw.pages.includes("pos"), "store keeper got only its store pages on first run (strict: no Purchase Orders)"); }
    assert.ok(!q.canPage((await store()).who, "settings"));
    await refuses(async () => await mr.setUserPages(await store(), await uid("engineer@demo.local"), ["stock"]), /Only Owner\/Admin/);
    await refuses(async () => await mr.setUserPages(await test(), await uid(T), ["stock"]), /opens every page/);
    assert.match((await mr.setUserPages(await test(), await uid("engineer@demo.local"), ["stock", "nonsense"])).notice!, /Page access saved/);
    assert.deepEqual((await eng()).who.pages, ["stock"]);
    await mr.setUserPages(await test(), await uid("engineer@demo.local"), []);
    const r = await mr.addRole(await test(), await uid("engineer@demo.local"), "accounts");
    assert.match(r.notice!, /Pages ticked for them: Accounts\./);
    await mr.removeRole(await test(), Number(await val("SELECT id FROM mr_roles WHERE user_id=? AND role='accounts'", await uid("engineer@demo.local"))));
    await mr.setUserPages(await test(), await uid("engineer@demo.local"), []);
    const id = (await mr.createUser(await test(), { name: "Viewer", email: "viewer@demo.local", password: "secret12", phone: "0501234567", pages: ["reports"] })).id!;
    assert.deepEqual((await q.loadWho(id, madar))!.pages, ["reports"]);
  });
  await step("others' requests: hidden from people without a part in them", async () => {
    const rid = (await mr.saveDraft(await eng(), null, header(), [{ description: "Sand", unit: "bag", qty: 1, est_price: 3 }])).id!;
    await mr.submitRequest(await eng(), rid);
    const req = await q.getRequest(rid, madar);
    assert.ok(q.canSeeRequest((await eng()).who, req), "own request");
    assert.ok(q.canSeeRequest((await test()).who, req), "admin");
    assert.ok(q.canSeeRequest((await store()).who, req), "the store keeper checks its stock");
    assert.ok(!q.canSeeRequest((await ctx("accounts@demo.local")).who, req), "accounts has no part in it");
    assert.ok(q.canSeeRequest((await ctx("viewer@demo.local")).who, req), "History & Reports page ticked: may open it");
    await mr.cancelRequest(await eng(), rid, "test");
  });
  await step("approval email (after the stock check): the requester is left out, unless approving your own requests is allowed", async () => {
    const mails = async (ref: string) => (await all<any>("SELECT intended_to FROM mr_mail_log WHERE subject LIKE ?", `Low stock — approval to buy needed: ${ref} %`)).map((m) => m.intended_to);
    const a = (await mr.saveDraft(await test(), null, header(), [{ description: "Sand", unit: "bag", qty: 1, est_price: 3 }])).id!;
    await mr.submitRequest(await test(), a);
    await mr.stockCheck(await store(), (await line(a, 1)).id, { result: "auto" });
    assert.equal((await line(a, 1)).status, "pending_approval", "sand is not a stock item: to buy");
    assert.ok(!(await mails((await q.getRequest(a, madar)).number)).includes(T), "switch off: Test (who raised it) gets no approval email");
    await mr.saveSettings(await test(), { allow_self_approve: "1" });
    const b = (await mr.saveDraft(await test(), null, header(), [{ description: "Sand", unit: "bag", qty: 1, est_price: 3 }])).id!;
    await mr.submitRequest(await test(), b);
    const notice = (await mr.stockCheck(await store(), (await line(b, 1)).id, { result: "auto" })).notice!;
    const ref = (await q.getRequest(b, madar)).number;
    assert.ok((await mails(ref)).includes(T), "switch on: Test gets the approval email with buttons");
    assert.match(notice, /Test/);
    assert.match(String(await val("SELECT html FROM mr_mail_log WHERE subject LIKE ? AND intended_to=?", `Low stock — approval to buy needed: ${ref} %`, T)), /You raised this request yourself/);
    await mr.saveSettings(await test(), { allow_self_approve: "0" });
    for (const id of [a, b]) await mr.cancelRequest(await test(), id, "test");
  });
  await step("nobody approves their own request unless the testing switch is on", async () => {
    const own = (await mr.saveDraft(await test(), null, header(), [{ description: "Sand", unit: "bag", qty: 2, est_price: 3 }])).id!;
    await mr.submitRequest(await test(), own);
    await mr.stockCheck(await test(), (await line(own, 1)).id, { result: "auto" });
    await refuses(async () => await mr.approve(await test(), own, [{ line_id: (await line(own, 1)).id, action: "approve" }]), /cannot approve a request you raised/);
    await mr.saveSettings(await test(), { allow_self_approve: "1" });
    await mr.approve(await test(), own, [{ line_id: (await line(own, 1)).id, action: "reject", reason: "Testing" }]);
    await mr.saveSettings(await test(), { allow_self_approve: "0" });
    assert.equal(await status(own), "rejected");
  });

  console.log("\nPurchase order (LPO)");
  let poId = 0;
  const supplierOther = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Emirates Tools & Hardware'", mankhool));
  await step("supplier list: own first, then other companies' grouped, repeats shown once; picking one copies it in", async () => {
    const opts = await mr.supplierOptions(madar);
    assert.ok(opts.mine.some((s: any) => s.name === "Al Noor Building Materials LLC"));
    assert.deepEqual(Object.keys(opts.groups), ["AL MANKHOOL"]);
    assert.ok(!opts.groups["AL MANKHOOL"].some((s: any) => s.name === "Al Noor Building Materials LLC"), "repeat name shown once");
    const copied = await mr.supplierIntoCompany(await coord(), supplierOther);
    assert.notEqual(copied, supplierOther);
    assert.equal((await one<any>("SELECT company_id FROM co_suppliers WHERE id=?", copied))!.company_id, madar);
    assert.equal(await mr.supplierIntoCompany(await coord(), supplierOther), copied, "second pick reuses the copy");
  });
  const alnoor = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", madar));
  const poHeader = async (o: Record<string, unknown> = {}) => ({ site_id: JVC, supplier_id: await alnoor(), payment_terms: "30 days", delivery_date: daysFromToday(5), contact_person: "Site Eng", ...o });
  await step("PO rules: only approved-to-buy lines, qty ≤ approved, price required, plain requester cannot raise", async () => {
    await refuses(async () => await mr.createPo(await eng(), await poHeader(), [{ request_line_id: (await line(rid, 4)).id, qty: 3, unit_price: 2550 }]), /Only a manager/);
    await refuses(async () => await mr.createPo(await coord(), await poHeader(), [{ request_line_id: (await line(rid, 1)).id, qty: 3, unit_price: 20 }]), /only “Approved – to buy”/);
    await refuses(async () => await mr.createPo(await coord(), await poHeader(), [{ request_line_id: (await line(rid, 4)).id, qty: 4, unit_price: 2550 }]), /cannot be more than the approved/);
    await refuses(async () => await mr.createPo(await coord(), await poHeader(), [{ request_line_id: (await line(rid, 3)).id, qty: 22, unit_price: 28 }]), /cannot be more than the approved 20/);
    await refuses(async () => await mr.createPo(await coord(), await poHeader(), [{ request_line_id: (await line(rid, 4)).id, qty: 3, unit_price: "" }]), /unit price/);
    await refuses(async () => await mr.createPo(await coord(), await poHeader({ site_id: await site("AYL") }), [{ request_line_id: (await line(rid, 4)).id, qty: 3, unit_price: 1 }]), /one PO delivers to one site/);
  });
  await step(`coordinator raises LPO-${Y}-0001 from approved lines → no second approval: Ready – email to supplier; lines LPO raised`, async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.createPo(await coord(), await poHeader(), [
      { request_line_id: (await line(rid, 4)).id, qty: 3, unit_price: 2550 },
      { request_line_id: (await line(rid, 3)).id, qty: 20, unit_price: 28 },
    ]);
    poId = r.id!;
    const po = await q.getPo(poId, madar);
    assert.equal(po.number, `LPO-${Y}-0001`);
    assert.equal(po.status, "approved", "request-only PO skips purchase approval");
    assert.equal(po.vat_rate, 5);
    assert.deepEqual([(await line(rid, 3)).status, (await line(rid, 4)).status], ["po_raised", "po_raised"]);
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
    assert.deepEqual(m.map((x) => x.intended_to), ["sales@alnoor.example"], "straight to the supplier; no purchase approver emailed");
    assert.match(m[0].subject, new RegExp(`^Local Purchase Order LPO-${Y}-0001`));
    assert.match(m[0].html, /LOCAL PURCHASE ORDER/);
    assert.doesNotMatch(m[0].html, /NOT APPROVED/);
    assert.equal(m[0].reply_to, "coordinator@demo.local", "the proforma invoice comes back to whoever sent it");
    assert.match(r.notice!, /Mark sent to supplier/, "fake supplier address: stays Ready until marked sent");
    const t = q.poTotals(await q.getPoLines(poId), 5);
    assert.equal(t.total, 8210);
    assert.equal(t.grand, 8620.5);
  });
  await step("a request-only LPO cannot be decided or re-sent for approval; it can be edited until sent (a line taken off goes back to Approved – raise LPO)", async () => {
    await refuses(async () => await mr.decidePo(await buyer(), poId, true, ""), /not waiting for purchase approval/);
    await refuses(async () => await mr.resendPoEmail(await coord(), poId), /Only a PO waiting for purchase approval/);
    await mr.updatePo(await coord(), poId, await poHeader(), [{ request_line_id: (await line(rid, 4)).id, qty: 3, unit_price: 2500 }]);
    assert.equal((await q.getPo(poId, madar)).status, "approved");
    assert.equal((await line(rid, 3)).status, "to_buy");
    await mr.updatePo(await coord(), poId, await poHeader(), [
      { request_line_id: (await line(rid, 4)).id, qty: 3, unit_price: 2500 },
      { request_line_id: (await line(rid, 3)).id, qty: 20, unit_price: 28 },
    ]);
    assert.equal((await line(rid, 3)).status, "po_raised");
    assert.equal((await q.getPo(poId, madar)).status, "approved");
  });
  let poD = 0;
  const helmets = (price = 30) => [{ description: "Safety helmets", unit: "pcs", qty: 5, unit_price: price }];
  await step(`a direct-purchase LPO keeps ONE purchase approval: LPO-${Y}-0002 waits, purchase approver emailed (NOT APPROVED)`, async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    poD = (await mr.createPo(await coord(), await poHeader(), helmets())).id!;
    const po = await q.getPo(poD, madar);
    assert.equal(po.number, `LPO-${Y}-0002`);
    assert.equal(po.status, "pending_approval");
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
    assert.deepEqual(m.map((x) => x.intended_to), ["purchase@demo.local"], "not the supplier yet");
    assert.match(m[0].subject, /^Purchase approval needed/);
    assert.match(m[0].html, /LOCAL PURCHASE ORDER/);
    assert.match(m[0].html, /NOT APPROVED/);
  });
  await step("“Sent” refused before approval; coordinator and request approver cannot decide when a purchase approver exists", async () => {
    await refuses(async () => await mr.poTransition(await coord(), poD, "sent"), /refused until the purchase is approved/);
    await refuses(async () => await mr.decidePo(await coord(), poD, true, ""), /Only a purchase approver/);
    await refuses(async () => await mr.decidePo(await test(), poD, true, ""), /Only a purchase approver/);
    await refuses(async () => await mr.uploadProforma(await coord(), poD, { file: "x.pdf" }), /once the LPO has been sent/);
  });
  await step("reject needs a reason; rejected PO can be edited and goes back for approval", async () => {
    await refuses(async () => await mr.decidePo(await buyer(), poD, false, ""), /reason/);
    await mr.decidePo(await buyer(), poD, false, "Price too high");
    assert.equal((await q.getPo(poD, madar)).status, "rejected");
    await mr.updatePo(await coord(), poD, await poHeader(), helmets(28));
    assert.equal((await q.getPo(poD, madar)).status, "pending_approval");
  });
  await step("“Send again” (email 6) re-sends with new links, sent as the coordinator; only for a PO waiting for approval", async () => {
    await refuses(async () => await mr.resendPoEmail(await eng(), poD), /cannot send PO emails/);
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.resendPoEmail(await coord(), poD);
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>?", before);
    assert.deepEqual(m.map((x) => x.intended_to), ["purchase@demo.local"]);
    assert.match(m[0].subject, /^Reminder — Purchase approval needed/);
    assert.equal(m[0].from_name, "Coordinator (demo) via Procurement");
    assert.equal(m[0].reply_to, "coordinator@demo.local");
    assert.match(r.notice!, /Purchase Approver \(demo\)/);
  });
  await step("one-click email link: older links replaced, link acts as that approver, works once; approved LPO goes to the supplier", async () => {
    const mails = await all<any>("SELECT html FROM mr_mail_log WHERE intended_to='purchase@demo.local' AND subject LIKE '%Purchase approval needed%' ORDER BY id");
    const tokenOf = (html: string) => /\/email\/po\?t=([A-Za-z0-9_-]+)/.exec(html)![1];
    const old = tokenOf(mails[0].html);
    const latest = tokenOf(mails[mails.length - 1].html);
    const oc = await mail.checkLink(old, "po");
    assert.equal(oc.ok, false);
    assert.match((oc as any).reason, /replaced|already used/);
    const c = await mail.checkLink(latest, "po");
    assert.ok(c.ok);
    const who = (await q.loadWho((c as any).row.user_id, madar))!;
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.decidePo({ cid: madar, who }, poD, true, "", "email link");
    await mail.markLinkUsed((c as any).row.id, "approve");
    assert.equal((await q.getPo(poD, madar)).status, "approved", "supplier address is fake: Ready – email to supplier");
    assert.match(r.notice!, /Mark sent to supplier/);
    const again = await mail.checkLink(latest, "po");
    assert.equal(again.ok, false);
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", before);
    const decided = m.find((x) => /Purchase approved/.test(x.subject))!;
    assert.ok(decided, "the raiser hears it was approved");
    assert.doesNotMatch(decided.html, /NOT APPROVED/);
    assert.ok(m.some((x) => x.intended_to === "sales@alnoor.example" && /^Local Purchase Order/.test(x.subject)), "then it is emailed to the supplier");
    await mr.poTransition(await coord(), poD, "cancelled");
    assert.equal((await q.getPo(poD, madar)).status, "cancelled");
  });

  console.log("\nLPO sent, Accounts copy, proforma invoice, payment");
  const pfFile = "pf-test.pdf";
  await step("before the LPO is sent: no proforma invoice, no payment", async () => {
    await refuses(async () => await mr.uploadProforma(await coord(), poId, { file: pfFile }), /once the LPO has been sent/);
    await refuses(async () => await mr.logPayment(await acc(), poId, "CHQ-1"), /only after the PO was sent/);
  });
  await step("Accounts team = the Accounts role + the fixed addresses in Settings", async () => {
    await refuses(async () => await mr.saveSettings(await test(), { accounts_emails: "not-an-email" }), /Not an email address/);
    await mr.saveSettings(await test(), { accounts_emails: "accounts.team@example.com" });
    assert.deepEqual((await notify.accountsTeam(madar)).map((p: any) => p.email), ["accounts@demo.local", "accounts.team@example.com"]);
  });
  await step("“Mark sent to supplier” → Sent; Accounts get their copy of the LPO; supplier confirms", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.poTransition(await coord(), poId, "sent");
    assert.equal((await q.getPo(poId, madar)).status, "sent");
    assert.ok((await q.getPo(poId, madar)).sent_at);
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", before);
    assert.deepEqual(m.map((x) => x.intended_to), ["accounts@demo.local", "accounts.team@example.com"]);
    assert.ok(m.every((x) => new RegExp(`^LPO sent to supplier \\(for Accounts\\): LPO-${Y}-0001`).test(x.subject)));
    assert.match(JSON.parse(m[0].attachments)[0].filename, new RegExp(`^LPO-${Y}-0001\\.pdf$`));
    assert.match(r.notice!, /Sent to supplier/);
    await refuses(async () => await mr.poTransition(await coord(), poId, "sent"), /refused/);
    await mr.poTransition(await coord(), poId, "confirmed");
    assert.equal((await q.getPo(poId, madar)).status, "confirmed");
  });
  await step("proforma upload rules: only whoever raises LPOs or Accounts (store keeper refused); file required; amount above 0", async () => {
    fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
    fs.writeFileSync(path.join(dir, "uploads", pfFile), "%PDF-1.4 proforma test");
    await refuses(async () => await mr.uploadProforma(await store(), poId, { file: pfFile }), /Only whoever raises LPOs, or Accounts/);
    await refuses(async () => await mr.uploadProforma(await eng(), poId, { file: pfFile }), /Only whoever raises LPOs, or Accounts/);
    await refuses(async () => await mr.uploadProforma(await coord(), poId, { file: "" }), /Choose the proforma invoice file/);
    await refuses(async () => await mr.uploadProforma(await coord(), poId, { file: pfFile, amount: "-5" }), /above 0/);
    assert.equal((await q.poDocs(poId)).length, 0);
  });
  await step("proforma invoice uploaded on the LPO → saved, emailed to Accounts (role + fixed address) with the file attached", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.uploadProforma(await coord(), poId, { file: pfFile, original_name: "Proforma PI-77.pdf", doc_ref: "PI-77", amount: "8463", notes: "Bank transfer" });
    assert.match(r.notice!, new RegExp(`Proforma invoice saved on LPO-${Y}-0001`));
    const docs = await q.poDocs(poId);
    assert.equal(docs.length, 1);
    assert.deepEqual([docs[0].kind, docs[0].doc_ref, docs[0].amount, docs[0].uploaded_by], ["proforma", "PI-77", 8463, await uid("coordinator@demo.local")]);
    assert.ok((await q.getPo(poId, madar)).proforma_at);
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", before);
    assert.deepEqual(m.map((x) => x.intended_to), ["accounts@demo.local", "accounts.team@example.com"]);
    assert.equal(m[0].subject, `Proforma invoice to pay: LPO-${Y}-0001 · Al Noor Building Materials LLC · AED 8,463.00`);
    assert.deepEqual(JSON.parse(m[0].attachments).map((f: any) => [f.filename, f.upload]), [["Proforma PI-77.pdf", pfFile]]);
    assert.doesNotMatch(m[0].html, /is not the LPO total/, "amount matches the LPO");
    // Accounts can upload a revised one; a different amount is flagged
    await mr.uploadProforma(await acc(), poId, { file: pfFile, doc_ref: "PI-77/R1", amount: "8000" });
    assert.equal((await q.poDocs(poId)).length, 2);
    assert.ok((await q.history("po", poId)).some((h: any) => h.action === "Revised proforma invoice uploaded"));
    assert.match(String(await val("SELECT html FROM mr_mail_log WHERE subject LIKE 'Proforma invoice to pay:%' ORDER BY id DESC LIMIT 1")), /is not the LPO total/);
  });
  await step("payment only by Accounts (or admin), reference required; the first payment tells the raiser, coordinators and store to expect delivery", async () => {
    await refuses(async () => await mr.logPayment(await eng(), poId, "CHQ-1"), /Only Accounts/);
    await refuses(async () => await mr.logPayment(await coord(), poId, "CHQ-1"), /Only Accounts/);
    await refuses(async () => await mr.logPayment(await buyer(), poId, "CHQ-1"), /Only Accounts/);
    await refuses(async () => await mr.logPayment(await store(), poId, "CHQ-1"), /Only Accounts/);
    await refuses(async () => await mr.logPayment(await acc(), poId, ""), /reference is required/);
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    await mr.logPayment(await acc(), poId, "CHQ-000123");
    const po = await q.getPo(poId, madar);
    assert.equal(po.payment_ref, "CHQ-000123");
    assert.ok(po.paid_at);
    assert.equal(po.paid_by, await uid("accounts@demo.local"));
    const m = await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", before);
    assert.deepEqual(m.map((x) => x.intended_to), ["coordinator@demo.local", "store@demo.local"]);
    assert.ok(m.every((x) => new RegExp(`^Paid — supplier can deliver: LPO-${Y}-0001`).test(x.subject)));
    const b2 = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    await mr.logPayment(await test(), poId, "CHQ-000123");
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>?", b2)), 0, "first payment only");
    assert.ok((await q.history("po", poId)).some((h: any) => h.action === "Payment updated"));
  });

  console.log("\nReceiving (GRN)");
  const pl = async () => await q.getPoLines(poId);
  const rebarPl = async () => (await pl()).find((l: any) => l.description.toLowerCase().includes("rebar"))!;
  const primerPl = async () => (await pl()).find((l: any) => l.description.includes("primer"))!;
  await step("receiving rules: location, ≤ still to come, reject reason, shelf-life dates, expired refused", async () => {
    await refuses(async () => await mr.receive(await eng(), poId, { location: "Yard A" }, [{ po_line_id: (await rebarPl()).id, qty: 1 }]), /store keeper/);
    await refuses(async () => await mr.receive(await store(), poId, { location: "" }, [{ po_line_id: (await rebarPl()).id, qty: 1 }]), /exact unit/);
    await refuses(async () => await mr.receive(await store(), poId, { location: "Yard A" }, [{ po_line_id: (await rebarPl()).id, qty: 4 }]), /still to come/);
    await refuses(async () => await mr.receive(await store(), poId, { location: "Yard A" }, [{ po_line_id: (await primerPl()).id, qty: 5 }]), /shelf-life/);
    await refuses(async () => await mr.receive(await store(), poId, { location: "Yard A" }, [{ po_line_id: (await primerPl()).id, qty: 5, expiry_date: "2020-01-01" }]), /expired/);
    await refuses(async () => await mr.receive(await store(), poId, { location: "Yard A" }, [{ po_line_id: (await primerPl()).id, qty: 5, rejected: 2, expiry_date: daysFromToday(300) }]), /needs a reason/);
  });
  await step(`GRN-${Y}-0001: rebar 2 of 3 + primer 20 (2 rejected, wet) → ledger “in”, PO Partially Delivered`, async () => {
    const r = await mr.receive(await store(), poId, { location: "Yard A, bay 3", dn_ref: "DN-881" }, [
      { po_line_id: (await rebarPl()).id, qty: 2 },
      { po_line_id: (await primerPl()).id, qty: 20, rejected: 2, reject_reason: "Dented pails", batch_date: "2026-11-01", expiry_date: daysFromToday(300) },
    ]);
    assert.match(r.notice!, new RegExp(`GRN-${Y}-0001`));
    assert.equal((await q.getPo(poId, madar)).status, "partially_delivered");
    assert.equal((await line(rid, 4)).status, "partially_delivered");
    assert.equal((await line(rid, 3)).status, "delivered");
    assert.ok((await line(rid, 3)).item_id, "primer got a stock item on receipt");
    assert.equal(await q.balance(await item("Steel rebar 12mm"), JVC), 7);
    assert.equal(await q.balance((await line(rid, 3)).item_id, JVC), 20);
  });
  await step("cancel refused once goods arrived (PO and request)", async () => {
    await refuses(async () => await mr.poTransition(await coord(), poId, "cancelled"), /once any goods arrived/);
    await refuses(async () => await mr.cancelRequest(await eng(), rid, "no longer needed"), /already bought/);
  });
  await step("closing a partly delivered PO marks received lines Delivered", async () => {
    await mr.poTransition(await coord(), poId, "closed");
    assert.equal((await q.getPo(poId, madar)).status, "closed");
    assert.equal((await line(rid, 4)).status, "delivered");
    assert.equal((await line(rid, 4)).received_qty, 2);
  });

  console.log("\nIssue (optional) and close");
  await step("issue rules: store keeper only, exact location required", async () => {
    await refuses(async () => await mr.issueLine(await eng(), (await line(rid, 1)).id, { location: "GF" }), /store keeper/);
    await refuses(async () => await mr.issueLine(await store(), (await line(rid, 1)).id, { location: "" }), /exact unit/);
  });
  await step("issue lines 1–3 → ledger “out”, lines Issued; the delivered rebar (line 4) stays in the store", async () => {
    for (const no of [1, 2, 3]) await mr.issueLine(await store(), (await line(rid, no)).id, { location: `GF slab, grid ${no}` });
    assert.deepEqual((await lines(rid)).map((l) => l.status), ["issued", "issued", "issued", "delivered"]);
    assert.equal((await line(rid, 1)).issued_qty, 40);
    assert.equal((await line(rid, 2)).issued_qty, 5);
    assert.equal(await q.balance(await cement(), JVC), 80);
    assert.equal(await q.balance(await item("Steel rebar 12mm"), JVC), 2);
    assert.equal(await status(rid), "delivered");
    assert.ok(q.closable(await q.getRequest(rid, madar), await lines(rid)), "issuing is optional: it can be closed now");
  });
  await step("close without issuing the rest → Closed; the delivered line is Kept in store and its stock is free again", async () => {
    await refuses(async () => await mr.closeRequest(await eng(), rid), /store keeper/);
    const r = await mr.closeRequest(await store(), rid);
    assert.match(r.notice!, /1 line\(s\) not issued stay in JVC Store/);
    assert.equal(await status(rid), "closed");
    assert.equal((await line(rid, 4)).status, "kept_in_store");
    assert.equal(await q.balance(await item("Steel rebar 12mm"), JVC), 2, "the goods stay in the store");
    assert.equal(await q.freeStock(await item("Steel rebar 12mm"), JVC), 2, "free for other requests");
    assert.ok((await q.history("request", rid)).some((h: any) => h.action === "Line 4 kept in store"));
    await refuses(async () => await mr.closeRequest(await store(), rid), /Already closed/);
  });
  await step("close with nothing issued: blocked while a line waits for the stock check; in stock → Kept in store, stock free again", async () => {
    const r = (await mr.saveDraft(await eng(), null, header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 10, est_price: 18 }])).id!;
    await mr.submitRequest(await eng(), r);
    await refuses(async () => await mr.closeRequest(await store(), r), /Line 1 is still on its way/);
    await mr.stockCheck(await store(), (await line(r, 1)).id, { result: "auto" });
    assert.equal((await line(r, 1)).status, "in_stock");
    assert.equal(await q.freeStock(await cement(), JVC), 70);
    await mr.closeRequest(await store(), r);
    assert.equal(await status(r), "closed");
    assert.equal((await line(r, 1)).status, "kept_in_store");
    assert.equal((await line(r, 1)).issued_qty ?? 0, 0);
    assert.equal(await q.balance(await cement(), JVC), 80, "nothing left the store");
    assert.equal(await q.freeStock(await cement(), JVC), 80, "and it is free again");
    await refuses(async () => await mr.issueLine(await store(), (await line(r, 1)).id, { location: "GF" }), /closed/);
  });

  console.log("\nTools: issue, overdue alert, late return");
  let tid = 0;
  await step("tool request → stock check: in stock, no approval → issue needs a future return date → Tools Out; close blocked while out", async () => {
    tid = (await mr.saveDraft(await eng(), null, header({ type: "tool" }), [{ description: "Concrete vibrator", unit: "pcs", qty: 1, est_price: 900 }])).id!;
    await mr.submitRequest(await eng(), tid);
    await mr.stockCheck(await store(), (await line(tid, 1)).id, { result: "auto" });
    assert.equal((await line(tid, 1)).status, "in_stock");
    assert.equal((await line(tid, 1)).approved_by, null, "no approval for a tool in stock");
    await refuses(async () => await mr.issueLine(await store(), (await line(tid, 1)).id, { location: "Roof" }), /expected return date/);
    await refuses(async () => await mr.issueLine(await store(), (await line(tid, 1)).id, { location: "Roof", expected_return: "2020-01-01" }), /past/);
    await mr.issueLine(await store(), (await line(tid, 1)).id, { location: "Roof", expected_return: daysFromToday(2) });
    assert.equal((await line(tid, 1)).status, "tools_out");
    assert.equal(await q.balance(await item("Concrete vibrator"), JVC), 1);
    await refuses(async () => await mr.closeRequest(await store(), tid), /Line 1 is still on its way/);
  });
  await step("daily cron sends one overdue alert per tool (coordinators + approvers), logged in history", async () => {
    await run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(-1), (await line(tid, 1)).id);
    assert.equal((await rep.overdueTools(madar)).length, 1);
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    assert.equal((await rep.cronToolOverdue()).length, 1);
    const to = (await all<any>("SELECT intended_to FROM mr_mail_log WHERE id>?", before)).map((m) => m.intended_to).sort();
    assert.deepEqual(to, ["coordinator@demo.local", "purchase@demo.local", "shahariyaschatheri10@gmail.com"]);
    assert.equal((await rep.cronToolOverdue()).length, 0, "only once per tool");
    assert.ok((await q.history("request", tid)).some((h: any) => h.action === "Tool overdue alert sent"));
  });
  await step("late return: condition required, back into stock as “return”, logged as late; then close", async () => {
    await refuses(async () => await mr.returnTool(await store(), (await line(tid, 1)).id, { condition: "" }), /condition/);
    await mr.returnTool(await store(), (await line(tid, 1)).id, { condition: "good", photo: "ret-c1-t.jpg" });
    assert.equal((await line(tid, 1)).status, "returned");
    assert.equal((await line(tid, 1)).return_late, 1);
    assert.equal(await q.balance(await item("Concrete vibrator"), JVC), 2);
    await mr.closeRequest(await store(), tid);
    assert.equal(await status(tid), "closed");
  });

  console.log("\nFree stock, cancel, delete");
  await step("free stock counts stock promised to other open lines", async () => {
    const a = (await mr.saveDraft(await eng(), null, header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 50, est_price: 18 }])).id!;
    const b = (await mr.saveDraft(await eng(), null, header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 50, est_price: 18 }])).id!;
    for (const r of [a, b]) await mr.submitRequest(await eng(), r);
    assert.equal(await q.freeStock(await item("Cement OPC 50kg"), JVC), 80, "waiting for the stock check promises nothing yet");
    await mr.stockCheck(await store(), (await line(a, 1)).id, { result: "auto" });
    assert.equal((await line(a, 1)).status, "in_stock");
    await mr.stockCheck(await store(), (await line(b, 1)).id, { result: "auto" });
    assert.equal((await line(b, 1)).stock_qty, 30, "80 on hand − 50 promised = 30 free");
    assert.equal((await line(b, 2)).qty, 20);
    assert.equal((await line(b, 2)).status, "pending_approval", "only the missing 20 wait for approval");
    await mr.cancelRequest(await eng(), a, "Plan changed");
    assert.equal((await line(a, 1)).status, "cancelled");
    assert.equal(await status(a), "cancelled");
  });
  await step("delete: requester only while waiting; manager with reason; one history line stays", async () => {
    const d = (await mr.saveDraft(await eng(), null, header(), [{ description: "Gloves", unit: "pair", qty: 10, est_price: 5 }])).id!;
    await mr.submitRequest(await eng(), d);
    const num = (await q.getRequest(d, madar)).number;
    await mr.stockCheck(await store(), (await line(d, 1)).id, { result: "auto" });
    await mr.approve(await test(), d, [{ line_id: (await line(d, 1)).id, action: "approve" }]);
    assert.equal((await line(d, 1)).status, "to_buy");
    await refuses(async () => await mr.deleteRequest(await eng(), d, "oops"), /only while it is a draft or waiting/);
    await refuses(async () => await mr.deleteRequest(await coord(), d, ""), /reason is required/);
    await mr.deleteRequest(await coord(), d, "Duplicate");
    assert.equal(await q.getRequest(d, madar), undefined);
    const h = (await one<any>("SELECT * FROM mr_history WHERE entity='request_deleted' AND ref=?", num))!;
    assert.match(h.note, /Gloves 10 pair/);
    assert.match(h.note, /Duplicate/);
    await refuses(async () => await mr.deleteRequest(await coord(), rid, "x"), /cannot be deleted/);
  });
  await step("numbers are shared across companies and never reused", async () => {
    const other = (await mr.saveDraft(await ctx(T, mankhool), null, { ...header(), site_id: await site("JVC", mankhool) }, [{ description: "Sand", unit: "bag", qty: 1, est_price: 3 }])).id!;
    await mr.submitRequest(await ctx(T, mankhool), other);
    const nums = (await all<any>("SELECT number FROM mr_requests WHERE number IS NOT NULL")).map((r) => r.number);
    assert.equal(new Set(nums).size, nums.length);
    assert.ok(Number((await q.getRequest(other, mankhool)).number.slice(-4)) > 5);
  });

  console.log("\nStock page rules");
  await step("opening/adjust need a reason and cannot go below 0; only that store's keeper or a manager", async () => {
    const cem = await item("Cement OPC 50kg");
    await refuses(async () => await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "adjust", qty: -5, reason: "" }), /reason/);
    await refuses(async () => await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "adjust", qty: -500, reason: "count" }), /below 0/);
    await refuses(async () => await mr.stockMove(await eng(), { item_id: cem, site_id: JVC, kind: "adjust", qty: 1, reason: "found" }), /store's keeper/);
    await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "adjust", qty: -2, reason: "Damaged bags" });
    assert.equal(await q.balance(cem, JVC), 78);
  });
  await step("set to counted quantity: records the difference, refuses below 0, no change, or another store's keeper", async () => {
    const cem = await item("Cement OPC 50kg");
    await refuses(async () => await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "count", qty: -1, reason: "Monthly count" }), /below 0/);
    await refuses(async () => await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "count", qty: "", reason: "Monthly count" }), /counted/);
    await refuses(async () => await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "count", qty: 78, reason: "Monthly count" }), /Nothing to change/);
    await refuses(async () => await mr.stockMove(await eng(), { item_id: cem, site_id: JVC, kind: "count", qty: 70, reason: "Monthly count" }), /store's keeper/);
    await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "count", qty: 75, reason: "Monthly count" });
    assert.equal(await q.balance(cem, JVC), 75);
    const last = await one<any>("SELECT * FROM mr_stock_ledger WHERE item_id=? AND site_id=? ORDER BY id DESC LIMIT 1", cem, JVC);
    assert.equal(Number(last.qty), -3);
    assert.match(String(last.reason ?? last.note ?? ""), /Counted 75 \(was 78\)/);
    await mr.stockMove(await store(), { item_id: cem, site_id: JVC, kind: "count", qty: 78, reason: "Recount" });
    assert.equal(await q.balance(cem, JVC), 78);
  });
  await step("stock running low: the request approvers are emailed once, again only after it was restocked", async () => {
    const sand = (await mr.createItem(await store(), { name: "Sand (washed)", unit: "ton", reorder_level: 5 })).id!;
    const alerts = async () => Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE subject LIKE 'Stock running low: Sand (washed)%'"));
    await mr.stockMove(await store(), { item_id: sand, site_id: JVC, kind: "opening", qty: 10, reason: "Delivery" });
    assert.equal(await alerts(), 0, "10 > 5: not low");
    const r = await mr.stockMove(await store(), { item_id: sand, site_id: JVC, kind: "adjust", qty: -6, reason: "Used on slab" });
    assert.match(r.notice!, /Sand \(washed\) is running low \(4 ton left\)/);
    assert.equal(await alerts(), 1);
    const to = (await all<any>("SELECT intended_to, to_addr, html FROM mr_mail_log WHERE subject LIKE 'Stock running low: Sand (washed)%'"))[0];
    const approvers = (await q.usersWithRole(madar, "request_approver")).map((u: any) => u.email);
    assert.ok(approvers.includes(to.intended_to || to.to_addr), "sent to a request approver");
    assert.match(to.html, /Used on slab/);
    await mr.stockMove(await store(), { item_id: sand, site_id: JVC, kind: "adjust", qty: -1, reason: "Used" });
    assert.equal(await alerts(), 1, "no second email while still low");
    await mr.stockMove(await store(), { item_id: sand, site_id: JVC, kind: "adjust", qty: 10, reason: "Delivery" });
    assert.equal((await one<any>("SELECT low_alert_at FROM mr_items WHERE id=?", sand)).low_alert_at, null, "reset once above the level");
    await mr.stockMove(await store(), { item_id: sand, site_id: JVC, kind: "count", qty: 2, reason: "Count" });
    assert.equal(await alerts(), 2, "alerts again after restocking");
    await mr.updateItem(await store(), sand, { reorder_level: 0 });
    assert.equal((await one<any>("SELECT low_alert_at FROM mr_items WHERE id=?", sand)).low_alert_at, null, "reorder level 0: never low");
    await mr.stockMove(await store(), { item_id: sand, site_id: JVC, kind: "count", qty: 0, reason: "Cleared" });
    await mr.deleteItem(await coord(), sand);
  });
  await step("tools are kept apart from materials; items can be moved between them", async () => {
    const flag = async (id: number) => (await one<any>("SELECT is_tool FROM mr_items WHERE id=?", id)).is_tool;
    assert.equal(await flag(await item("Concrete vibrator")), 1, "seeded Tools item is a tool");
    assert.equal(await flag(await item("Cement OPC 50kg")), 0, "cement is a material");
    const drill = (await mr.createItem(await store(), { name: "Hammer drill", unit: "pcs", is_tool: "1" })).id!;
    assert.equal(await flag(drill), 1);
    assert.match((await mr.setItemTool(await store(), drill, false)).notice!, /moved to Materials/);
    assert.equal(await flag(drill), 0);
    await mr.setItemTool(await store(), drill, true);
    assert.equal(await flag(drill), 1);
    await refuses(async () => await mr.setItemTool(await eng(), drill, false), /store keeper or a manager/);
    assert.match((await mr.deleteItem(await coord(), drill)).notice!, /deleted|hidden/);
  });
  await step("delete item: needs a manager, refused while in stock, hidden when it has history", async () => {
    await refuses(async () => await mr.deleteItem(await store(), await item("Plywood 18mm")), /needs a manager/);
    await refuses(async () => await mr.deleteItem(await coord(), await item("Cement OPC 50kg")), /still in stock/);
    const fresh = (await mr.createItem(await store(), { name: "Spare item", unit: "pcs" })).id!;
    assert.match((await mr.deleteItem(await coord(), fresh)).notice!, /deleted/);
    const vib = await item("Concrete vibrator");
    await mr.stockMove(await store(), { item_id: vib, site_id: JVC, kind: "adjust", qty: -2, reason: "Sent for repair" });
    assert.match((await mr.deleteItem(await coord(), vib)).notice!, /hidden/);
  });

  console.log("\nReports and weekly email");
  await step("tiles, sections and emailed report", async () => {
    const t = await rep.tiles(madar);
    assert.ok(t.awaiting >= 0);
    assert.ok((await rep.lowStock(madar)).some((i: any) => i.name === "Plywood 18mm"), "plywood (0 ≤ reorder 10) is low");
    const sp = await rep.spend(madar, rep.defaultFilter());
    assert.equal(Math.round(sp.bySupplier[0].amount * 100) / 100, Math.round((3 * 2500 + 20 * 28) * 1.05 * 100) / 100);
    for (const [kind, rows] of [["supplier", sp.bySupplier], ["site", sp.byProject]] as const) for (const r of rows) {
      const f = rep.defaultFilter();
      const ids = kind === "supplier" ? await rep.spendPoIds(madar, f, r.id) : await rep.spendPoIds(madar, { ...f, site: r.id });
      assert.equal(ids.length, r.pos, `${kind} bar opens as many POs as it counts`);
      let sum = 0;
      for (const id of ids) sum += q.poTotals(await q.getPoLines(id), (await q.getPo(id, madar))!.vat_rate).grand;
      assert.ok(Math.abs(sum - r.amount) < 0.05, `${kind} bar opens POs that add up to it`);
    }
    const html = await rep.reportHtml(madar);
    assert.match(html, /Awaiting approval/);
    assert.match(html, /Spend by month/);
    const res = await rep.emailReport(madar);
    assert.match(res, /Outbox|Emailed/);
    await mr.saveSettings(await test(), { report_to: "boss@example.com" });
    assert.deepEqual((await rep.reportRecipients(madar)).map((r: any) => r.email), ["boss@example.com"]);
    await refuses(async () => await mr.saveSettings(await test(), { report_to: "not-an-email" }), /Not an email/);
  });
  await step("settings: roles, sites and history of changes", async () => {
    await refuses(async () => await mr.addRole(await eng(), await uid("engineer@demo.local"), "coordinator"), /Settings access/);
    await mr.addRole(await test(), await uid("engineer@demo.local"), "store_keeper", await site("AYL"));
    assert.ok(q.keepsSite((await eng()).who, await site("AYL")));
    assert.ok(!q.keepsSite((await eng()).who, JVC));
    const roleId = Number(await val("SELECT id FROM mr_roles WHERE user_id=? AND role='store_keeper'", await uid("engineer@demo.local")));
    await mr.removeRole(await test(), roleId);
    await mr.saveSite(await test(), null, { code: "DXB", name: "Downtown Tower", kind: "building", store_name: "" });
    await refuses(async () => await mr.saveSite(await test(), null, { code: "DXB", name: "Dup", kind: "building", store_name: "" }), /already used/);
    assert.ok(Number(await val("SELECT COUNT(*) FROM mr_history WHERE entity='settings'")) >= 4);
  });

  console.log("\nEmails (who gets what, sender, switch)");
  const newMails = (before: number) => all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", before);
  const raise = async () => {
    const id = (await mr.saveDraft(await eng(), null, header(), [{ description: "Binding wire", unit: "kg", qty: 10, est_price: 4 }, { description: "Nails", unit: "kg", qty: 5, est_price: 6 }])).id!;
    return id;
  };
  let mailRid = 0;
  await step("email 4 + 2: submit → store keeper and coordinator get “check stock” (no buttons to approve); the “New requests also go to” box gets the MRF copy", async () => {
    await mr.saveSettings(await test(), { new_request_cc: "site.office@example.com" });
    await refuses(async () => await mr.saveSettings(await test(), { new_request_cc: "not-an-email" }), /Not an email address/);
    mailRid = await raise();
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.submitRequest(await eng(), mailRid);
    const m = await newMails(before);
    assert.deepEqual(m.map((x) => x.intended_to), ["store@demo.local", "coordinator@demo.local", "site.office@example.com"]);
    assert.match(m[0].subject, /^New request — check stock:/);
    assert.match(m[0].html, /Check stock/);
    assert.ok(!m.some((x) => /\/email\/request\?t=/.test(x.html)), "nobody can approve yet");
    assert.match(m[2].subject, /for information/);
    assert.match(m[2].html, /Material Request Form \(MRF\) — JVC School Project/);
    assert.match(m[2].html, /Delivery &amp; Offloading[\s\S]*Shelf Life \/ Expiry Check[\s\S]*Approval/);
    assert.equal(m[0].from_name, "Site Engineer (demo) via Procurement");
    assert.equal(m[0].reply_to, "engineer@demo.local");
    assert.match(r.notice!, /Not sent to Store Keeper \(demo\), Coordinator \(demo\)/);
    await mr.saveSettings(await test(), { new_request_cc: "" });
  });
  await step("email 1: after the last stock check the approver gets the MRF layout of the low-stock items with buttons, sent as the store keeper", async () => {
    await mr.stockCheck(await store(), (await line(mailRid, 1)).id, { result: "auto" });
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.stockCheck(await store(), (await line(mailRid, 2)).id, { result: "auto" });
    const m = await newMails(before);
    assert.deepEqual(m.map((x) => x.intended_to), [T]);
    assert.match(m[0].subject, /^Low stock — approval to buy needed:/);
    assert.match(m[0].html, /Material Request Form \(MRF\) — JVC School Project/);
    assert.match(m[0].html, /\/email\/request\?t=.*a=approve/);
    assert.equal(m[0].from_name, "Store Keeper (demo) via Procurement");
    assert.equal(m[0].reply_to, "store@demo.local");
    assert.match(r.notice!, /Email is off .*Test/);
  });
  await step("PDFs: approval and copy emails carry the MRF as a PDF; Chrome turns it into a real PDF; emails stack on a phone", async () => {
    const m = (await all<any>("SELECT * FROM mr_mail_log WHERE subject LIKE 'Low stock — approval to buy needed%' ORDER BY id DESC LIMIT 1"))[0];
    const files = JSON.parse(m.attachments);
    assert.equal(files.length, 1);
    assert.match(files[0].filename, new RegExp(`^MRF-JVC-${Y}-\\d{4}\\.pdf$`));
    assert.match(files[0].html, /Reference: Typical Shelf Life/);
    assert.match(m.html, /<meta name="viewport"/);
    assert.match(m.html, /@media only screen and \(max-width:620px\)/);
    assert.match(m.html, /class="mr-rt"/);
    const { htmlToPdf, chromePath } = await import("../lib/pdf");
    if (chromePath()) {
      const pdf = await htmlToPdf(files[0].html, files[0].filename);
      assert.ok(pdf && pdf.subarray(0, 5).toString() === "%PDF-", "a real PDF");
      assert.ok(pdf!.length > 20_000);
    }
    const cs = (await all<any>("SELECT attachments FROM mr_mail_log WHERE subject LIKE 'New request — check stock%' ORDER BY id DESC LIMIT 1"))[0];
    assert.match(JSON.parse(cs.attachments)[0].filename, new RegExp(`^MRF-JVC-${Y}-\\d{4}\\.pdf$`), "the check-stock email carries the MRF too");
    const lpo = (await all<any>("SELECT attachments FROM mr_mail_log WHERE subject LIKE '%Purchase approval needed%' ORDER BY id DESC LIMIT 1"))[0];
    assert.match(JSON.parse(lpo.attachments)[0].filename, new RegExp(`^LPO-${Y}-\\d{4}\\.pdf$`));
  });
  await step("email 3 + 5: partly approved → requester gets the decision with comments; the coordinator gets “Approved to buy — raise LPO”", async () => {
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    await mr.approve(await test(), mailRid, [{ line_id: (await line(mailRid, 1)).id, action: "approve", qty: 8 }, { line_id: (await line(mailRid, 2)).id, action: "reject", reason: "Use stock nails" }]);
    const m = await newMails(before);
    const toEng = m.filter((x) => x.intended_to === "engineer@demo.local");
    assert.equal(toEng.length, 1);
    assert.match(toEng[0].subject, /^Partly approved:/);
    assert.match(toEng[0].html, /Use stock nails/);
    const lpo = m.filter((x) => /^Approved to buy — raise LPO/.test(x.subject)).map((x) => x.intended_to).sort();
    assert.deepEqual(lpo, ["coordinator@demo.local"]);
    assert.ok(!m.some((x) => x.intended_to === "store@demo.local"), "the store already checked: not emailed again");
    assert.equal(m[0].from_name, "Test via Procurement");
  });
  await step("all rejected → only the requester is emailed (no raise-LPO email)", async () => {
    const id = await raise();
    await mr.submitRequest(await eng(), id);
    for (const l of await lines(id)) await mr.stockCheck(await store(), l.id, { result: "auto" });
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    await mr.approve(await test(), id, (await lines(id)).map((l) => ({ line_id: l.id, action: "reject" as const, reason: "Not needed" })));
    const m = await newMails(before);
    assert.deepEqual(m.map((x) => x.intended_to), ["engineer@demo.local"]);
    assert.match(m[0].subject, /^Rejected:/);
  });
  await step("made-up addresses (demo users, examples) are never sent to, and the page says so", async () => {
    assert.equal(mail.undeliverable("store@demo.local"), true);
    assert.equal(mail.undeliverable("site.office@example.com"), true);
    assert.equal(mail.undeliverable("tenantcare@ainalreempro.com"), false);
    assert.equal(mail.undeliverable("shahariyaschatheri10@gmail.com"), false);
    const id = await raise();
    await mr.submitRequest(await eng(), id);
    for (const l of await lines(id)) await mr.stockCheck(await store(), l.id, { result: "auto" });
    const r = await mr.approve(await test(), id, (await lines(id)).map((l) => ({ line_id: l.id, action: "approve" as const })));
    assert.match(r.notice!, /Not sent to Site Engineer \(demo\): not a real email address/);
    assert.equal((await one<any>("SELECT status FROM mr_mail_log WHERE intended_to='engineer@demo.local' ORDER BY id DESC LIMIT 1"))!.status, "skipped");
  });
  await step("the page says why nobody was emailed (raiser is the only approver)", async () => {
    const own = (await mr.saveDraft(await test(), null, header(), [{ description: "Tape", unit: "pcs", qty: 1, est_price: 1 }])).id!;
    await mr.submitRequest(await test(), own);
    const r = await mr.stockCheck(await test(), (await line(own, 1)).id, { result: "auto" });
    assert.match(r.notice!, /No approval email sent: the only request approver is the person who raised it/);
  });
  await step("master switch off: the step still saves, the message says email is turned off; sender name is used", async () => {
    await mail.saveEmailSettings(await uid(T), false, "Ain Alreem Properties");
    assert.equal(await mail.emailEnabled(), false);
    const id = await raise();
    let before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    await mr.submitRequest(await eng(), id);
    assert.equal(await status(id), "approved_stock_check");
    assert.equal((await newMails(before))[0].from_name, "Site Engineer (demo) via Ain Alreem Properties");
    await mr.stockCheck(await store(), (await line(id, 1)).id, { result: "auto" });
    before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    const r = await mr.stockCheck(await store(), (await line(id, 2)).id, { result: "auto" });
    assert.equal(await status(id), "pending_approval");
    assert.match(r.notice!, /turned off in Settings → Email/);
    assert.equal((await newMails(before))[0].from_name, "Store Keeper (demo) via Ain Alreem Properties");
    assert.equal((await newMails(before))[0].status, "off");
    await mail.saveEmailSettings(await uid(T), true, "Procurement");
  });

  console.log("\nSpec checks: tool limit, suppliers, live stock check");
  await step("tool/equipment at or above the AED limit: only the purchase approver can approve (spec §7)", async () => {
    await refuses(async () => await mr.saveSettings(await test(), { tool_approval_threshold: "-5" }), /limit/);
    await mr.saveSettings(await test(), { tool_approval_threshold: "2000" });
    const big = (await mr.saveDraft(await eng(), null, header({ type: "tool" }), [{ description: "Generator 10kVA", unit: "pcs", qty: 1, est_price: 2500 }])).id!;
    const small = (await mr.saveDraft(await eng(), null, header({ type: "tool" }), [{ description: "Angle grinder", unit: "pcs", qty: 1, est_price: 300 }])).id!;
    const mat = (await mr.saveDraft(await eng(), null, header(), [{ description: "Waterproof membrane", unit: "roll", qty: 1, est_price: 5000 }])).id!;
    const before = Number(await val("SELECT COUNT(*) FROM mr_mail_log"));
    await mr.submitRequest(await eng(), big);
    await mr.stockCheck(await store(), (await line(big, 1)).id, { result: "auto" });
    const to = (await all<any>("SELECT intended_to FROM mr_mail_log WHERE id>? AND subject LIKE 'Low stock — approval to buy needed%'", before)).map((m) => m.intended_to);
    assert.deepEqual(to, ["purchase@demo.local"], "over-limit tool request goes to the purchase approver");
    for (const r of [small, mat]) {
      await mr.submitRequest(await eng(), r);
      await mr.stockCheck(await store(), (await line(r, 1)).id, { result: "auto" });
    }
    await refuses(async () => await mr.approve(await test(), big, [{ line_id: (await line(big, 1)).id, action: "approve" }]), /purchase approver/);
    assert.ok(!(await q.approvableRequests(madar, (await test()).who)).some((r: any) => r.id === big), "not in the request approver's queue");
    assert.ok((await q.approvableRequests(madar, (await buyer()).who)).some((r: any) => r.id === big), "in the purchase approver's queue");
    await mr.approve(await buyer(), big, [{ line_id: (await line(big, 1)).id, action: "approve" }]);
    assert.equal((await line(big, 1)).status, "to_buy");
    await refuses(async () => await mr.approve(await buyer(), small, [{ line_id: (await line(small, 1)).id, action: "approve" }]), /Request approver role/);
    await mr.approve(await test(), small, [{ line_id: (await line(small, 1)).id, action: "approve" }]);
    await mr.approve(await test(), mat, [{ line_id: (await line(mat, 1)).id, action: "approve" }]); // materials are not affected by the tool limit
    assert.deepEqual([(await line(small, 1)).status, (await line(mat, 1)).status], ["to_buy", "to_buy"]);
    await mr.saveSettings(await test(), { tool_approval_threshold: "0" });
  });
  await step("one request with materials and tools: each line follows its own rules, start to finish", async () => {
    const poker = (await mr.createItem(await store(), { name: "Poker vibrator", unit: "pcs", is_tool: "1" })).id!;
    await mr.stockMove(await store(), { item_id: poker, site_id: JVC, kind: "opening", qty: 1, reason: "New tool" });
    const V = { description: "Poker vibrator", unit: "pcs", qty: 1, est_price: 900 }, C = { description: "Cement OPC 50kg", unit: "bag", qty: 1, est_price: 18 };
    const type = async (id: number) => (await q.getRequest(id, madar)).type;
    const draft = async (t: string, ls: any[]) => (await mr.saveDraft(await eng(), null, header({ type: t }), ls)).id!;
    assert.equal(await type(await draft("material", [C, V])), "mixed", "a tool on a material request makes it Material + Tools");
    assert.equal(await type(await draft("mixed", [{ ...C, is_tool: true }])), "material", "the Stock list knows cement is a material");
    const r = await draft("mixed", [C, V, { description: "Laser measure", unit: "pcs", qty: 1, est_price: 300, is_tool: true }, { description: "Tile spacers", unit: "box", qty: 1, est_price: 10 }]);
    assert.equal(await type(r), "mixed");
    assert.deepEqual((await q.getLines(r)).map((l: any) => l.is_tool), [0, 1, 1, 0]);
    // Only the tools count for the tool limit
    await mr.saveSettings(await test(), { tool_approval_threshold: "1201" });
    assert.deepEqual([(await q.toolLimit(madar, await q.getRequest(r, madar), await q.getLines(r))).value, (await q.toolLimit(madar, await q.getRequest(r, madar), await q.getLines(r))).needs], [1200, false]);
    await mr.saveSettings(await test(), { tool_approval_threshold: "1200" });
    assert.ok((await q.toolLimit(madar, await q.getRequest(r, madar), await q.getLines(r))).needs);
    await mr.saveSettings(await test(), { tool_approval_threshold: "0" });
    await mr.submitRequest(await eng(), r);
    await refuses(async () => await mr.stockCheck(await store(), (await line(r, 1)).id, { item_id: await item("Poker vibrator"), result: "auto" }), /is a tool, but line 1 asks for a material/);
    for (const no of [1, 2]) await mr.stockCheck(await store(), (await line(r, no)).id, { result: "auto" });
    await mr.stockCheck(await store(), (await line(r, 3)).id, { new_item_name: "Laser measure", result: "buy" });
    await mr.stockCheck(await store(), (await line(r, 4)).id, { new_item_name: "Tile spacers", result: "buy" });
    assert.deepEqual(await Promise.all(["Laser measure", "Tile spacers"].map(async (n) => Number(await val("SELECT is_tool FROM mr_items WHERE id=?", await item(n))))), [1, 0], "new items go to the right Stock tab");
    assert.deepEqual((await q.getLines(r)).map((l: any) => l.status), ["in_stock", "in_stock", "pending_approval", "pending_approval"], "only what is bought waits for approval");
    const both = async (ret?: string) => await mr.issueGin(await store(), { request_id: r, location: "Roof", lines: [{ line_id: (await line(r, 1)).id }, { line_id: (await line(r, 2)).id, expected_return: ret }] });
    await refuses(async () => await both(), /expected return date/);
    await both(daysFromToday(2));
    assert.deepEqual([(await line(r, 1)).status, (await line(r, 2)).status], ["issued", "tools_out"], "material used up, tool on loan, one GIN");
    assert.equal((await line(r, 1)).expected_return, null);
    await mr.returnTool(await store(), (await line(r, 2)).id, { condition: "good", photo: "ret-c1-t.jpg" });
    assert.equal((await line(r, 2)).status, "returned");
    // Amending the last tool into a material makes it a material request
    const a = await draft("mixed", [C, V]);
    await mr.submitRequest(await eng(), a);
    await mr.amendLine(await eng(), (await line(a, 2)).id, { description: "Plywood 18mm", unit: "sheet" }, "wrong item");
    assert.deepEqual([(await line(a, 2)).is_tool, await type(a)], [0, "material"]);
    await mr.cancelRequest(await eng(), a, "test done");
  });
  await step("suppliers: master record with trade licence and categories; edits kept; price history, last quote and delivery", async () => {
    await refuses(async () => await mr.saveSupplier(await eng(), null, { name: "X" }), /cannot change suppliers/);
    await refuses(async () => await mr.saveSupplier(await coord(), null, { name: "" }), /name is required/);
    await refuses(async () => await mr.saveSupplier(await coord(), null, { name: "al noor building materials llc" }), /already exists/);
    const id = (await mr.saveSupplier(await coord(), null, { name: "Dubai Tools Trading", phone: "04 111 2222", trade_licence: "TL-778", categories: "Power tools, generators" })).id!;
    await mr.saveSupplier(await coord(), id, { name: "Dubai Tools Trading", phone: "04 111 3333", trade_licence: "TL-778", categories: "Power tools, generators" });
    const h = await q.history("supplier", id);
    assert.ok(h.some((x: any) => x.action === "Phone changed" && x.old_value === "04 111 2222" && x.new_value === "04 111 3333"));
    const d = (await sup.supplierDetail(madar, await alnoor()))!;
    assert.ok(d.prices.length > 0, "Al Noor has price history from its POs");
    assert.ok(d.prices.some((p: any) => p.description === "Bitumen primer" || p.unit_price > 0));
    assert.ok(d.lastQuote, "last quote date");
    assert.ok(d.lastDelivery, "last delivery date");
    const alnoorId = await alnoor();
    const row = (await sup.supplierList(madar)).find((x: any) => x.id === alnoorId);
    assert.ok(row.pos >= 1 && row.last_delivery);
    assert.match((await mr.setSupplierActive(await coord(), id, false)).notice!, /inactive/);
    assert.ok(!(await mr.supplierOptions(madar)).mine.some((x: any) => x.id === id), "inactive supplier is not offered on new POs");
  });
  await step("receiving screen: POs still to come per store, GRN log with rejected/damaged flagged", async () => {
    const recv = await_recv;
    const storeSites = (await recv.receivingSites(madar, (await store()).who)).map((x: any) => x.id);
    assert.ok(storeSites.includes(JVC));
    const engSites = await recv.receivingSites(madar, (await eng()).who);
    assert.equal(engSites.length, 0, "an engineer receives nowhere");
    const log = await recv.grnLog(madar, storeSites);
    assert.ok(log.length > 0, "goods received earlier show in the log");
    for (const w of await recv.waitingPos(madar, storeSites)) assert.ok(recv.RECEIVABLE.includes(w.status) && w.open.length > 0);
  });
  await step("new request form knows what is already in stock (live stock check)", async () => {
    const f = await forms.requestFormData(madar);
    const cem = f.stock.find((x) => x.name === "Cement OPC 50kg")!;
    assert.ok(cem && cem.free[JVC] > 0, "cement is free at the JVC store");
    assert.equal(cem.free[JVC], await q.freeStock(await item("Cement OPC 50kg"), JVC));
  });

  console.log("\nDirect purchases (PO with no request)");
  await step("a PO can be raised with no request: typed lines are checked, received goods go into the store", async () => {
    const hdr = { site_id: JVC, supplier_id: await alnoor(), payment_terms: "Cash", vat_rate: 5 };
    await refuses(async () => await mr.createPo(await coord(), hdr, []), /at least one line/);
    await refuses(async () => await mr.createPo(await coord(), hdr, [{ description: "", unit: "pcs", qty: 1, unit_price: 5 }]), /at least one line|describe/);
    await refuses(async () => await mr.createPo(await coord(), hdr, [{ description: "Safety gloves", unit: "", qty: 1, unit_price: 5 }]), /choose a unit/);
    await refuses(async () => await mr.createPo(await coord(), hdr, [{ description: "Safety gloves", unit: "pair", qty: 0, unit_price: 5 }]), /above 0/);
    await refuses(async () => await mr.createPo(await coord(), hdr, [{ description: "Safety gloves", unit: "pair", qty: 10, unit_price: "" }]), /unit price/);
    await refuses(async () => await mr.createPo(await eng(), hdr, [{ description: "Safety gloves", unit: "pair", qty: 10, unit_price: 5 }]), /Only a manager/);
    const cem = await item("Cement OPC 50kg");
    const cemBefore = await q.balance(cem, JVC);
    const r = await mr.createPo(await coord(), hdr, [
      { description: "Safety gloves", unit: "pair", qty: 10, unit_price: 5 },
      { item_id: cem, qty: 4, unit_price: 20 },
    ]);
    const poId = r.id!;
    const pl = await q.getPoLines(poId);
    assert.equal(pl.length, 2);
    assert.ok(pl.every((l: any) => l.request_line_id == null), "no request behind these lines");
    assert.equal(pl[1].description, "Cement OPC 50kg");
    assert.equal(pl[1].unit, "bag");
    assert.match(String(await val("SELECT note FROM mr_history WHERE entity='po' AND entity_id=? AND action='PO raised'", poId)), /2 bought directly/);
    assert.equal((await q.getPo(poId, madar)).status, "pending_approval", "bought directly: the one purchase approval");
    assert.match(r.notice!, /Waiting for purchase approval/);
    await mr.decidePo(await buyer(), poId, true, "");
    assert.equal((await q.getPo(poId, madar)).status, "approved");
    await mr.poTransition(await coord(), poId, "sent");
    assert.equal((await q.getPo(poId, madar)).paid_at, null, "not paid yet");
    const lid = (d: string) => pl.find((l: any) => l.description === d).id;
    // The store can receive before Accounts paid (the app warns, the rules allow it)
    await mr.receive(await store(), poId, { location: "Store room A" }, [{ po_line_id: lid("Safety gloves"), qty: 6 }, { po_line_id: lid("Cement OPC 50kg"), qty: 4 }]);
    assert.equal((await q.getPo(poId, madar)).status, "partially_delivered");
    assert.equal(await q.balance(cem, JVC), cemBefore + 4, "cement went into the JVC store");
    const gloves = await item("Safety gloves");
    assert.ok(gloves, "a new stock item was created for the gloves");
    assert.equal(await q.balance(gloves, JVC), 6);
    await refuses(async () => await mr.receive(await store(), poId, { location: "Store room A" }, [{ po_line_id: lid("Safety gloves"), qty: 5 }]), /only 4 pair is still to come/);
    await mr.receive(await store(), poId, { location: "Store room A" }, [{ po_line_id: lid("Safety gloves"), qty: 4 }]);
    assert.equal((await q.getPo(poId, madar)).status, "fully_delivered");
    assert.equal(await q.balance(gloves, JVC), 10);
    assert.match((await mr.poTransition(await coord(), poId, "closed")).notice!, /PO closed/);
  });

  console.log("\nPart deliveries (a truck brings half the order)");
  await step("LPO 021 case: 756 of 1,512 arrive → PART delivery, everyone emailed, gate check says the next truck is expected", async () => {
    const recv = await import("../lib/receiving");
    const autoLib = await import("../lib/automation");
    const hdr = { site_id: JVC, supplier_id: await alnoor(), payment_terms: "Bank transfer", vat_rate: 5, delivery_date: daysFromToday(-1) };
    const poId = (await mr.createPo(await coord(), hdr, [
      { description: "10\" Solid Block", unit: "pcs", qty: 630, unit_price: 7.7 },
      { description: "8\" Solid Block", unit: "pcs", qty: 1512, unit_price: 6.2 },
    ])).id!;
    await mr.decidePo(await buyer(), poId, true, "");
    await mr.poTransition(await coord(), poId, "sent");
    const po = await q.getPo(poId, madar);
    const lid = async (d: string) => (await q.getPoLines(poId)).find((l: any) => l.description === d).id;
    await refuses(async () => await mr.receive(await store(), poId, { location: "Block yard" }, [{ po_line_id: await lid("8\" Solid Block"), qty: "" }, { po_line_id: await lid("10\" Solid Block"), qty: "" }]), /at least one line/);

    // Saturday: the first truck, 756 pcs of 8" only
    const before = Number(await val("SELECT MAX(id) FROM mr_mail_log"));
    const r = await mr.receive(await store(), poId, { location: "Block yard", dn_ref: "626012114" }, [{ po_line_id: await lid("8\" Solid Block"), qty: 756 }, { po_line_id: await lid("10\" Solid Block"), qty: "" }]);
    assert.equal((await q.getPo(poId, madar)).status, "partially_delivered");
    assert.match(r.notice!, /PART delivery: still to come 630 pcs 10" Solid Block, 756 pcs 8" Solid Block/);
    const mails = await all<any>("SELECT * FROM mr_mail_log WHERE id>? AND subject LIKE 'Part delivery%'", before);
    assert.ok(mails.length >= 2, "part-delivery email went out");
    const to = mails.map((m) => m.intended_to);
    assert.ok(to.includes("coordinator@demo.local") && to.includes("store@demo.local"), `raised-by/coordinator and store keeper told: ${to}`);
    assert.match(mails[0].subject, new RegExp(po.number));
    assert.match(mails[0].html, /Still to come/);
    assert.match(mails[0].html, /756 pcs/);
    assert.match(String(await val("SELECT action FROM mr_history WHERE entity='po' AND entity_id=? ORDER BY id DESC LIMIT 1", poId)), /Part delivery/);

    // Today: the second truck at the gate. By LPO number, by its last digits and by supplier name, it is expected.
    const digits = po.number.split("-").pop()!;
    for (const text of [po.number, digits, `LPO No. ${digits}`, "Al Noor"]) {
      const g = await recv.gateCheck(madar, [JVC], text);
      const hit = g.open.find((p: any) => p.id === poId);
      assert.ok(hit, `gate check finds it by “${text}”`);
      assert.equal(hit.deliveries, 1);
      assert.deepEqual(hit.open.map((l: any) => l.rest).sort(), [630, 756]);
    }
    assert.deepEqual(await recv.gateCheck(madar, [JVC], "Nobody Trading"), { open: [], done: [] }, "an unknown truck is not expected");
    const expect = (await autoLib.deliveriesToExpect(madar, JVC)).find((p: any) => p.id === poId);
    assert.equal(expect?.why, "Part delivered, rest to come");

    // Morning list of deliveries to expect
    const b2 = Number(await val("SELECT MAX(id) FROM mr_mail_log"));
    await autoLib.deliveryList(madar, [], true);
    const list = await all<any>("SELECT * FROM mr_mail_log WHERE id>? AND subject LIKE 'Deliveries to expect%'", b2);
    assert.ok(list.some((m) => m.intended_to === "store@demo.local" && m.html.includes(po.number) && /Part delivered/.test(m.html)), "store keeper gets the morning list");
    const b3 = Number(await val("SELECT MAX(id) FROM mr_mail_log"));
    await autoLib.deliveryList(madar, []);
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>? AND subject LIKE 'Deliveries to expect%'", b3)), 0, "sent once a day only");

    // The rest arrives: more than expected is refused, the right amount completes the LPO with no new part-delivery email
    await refuses(async () => await mr.receive(await store(), poId, { location: "Block yard" }, [{ po_line_id: await lid("8\" Solid Block"), qty: 800 }]), /only 756 pcs is still to come/);
    const b4 = Number(await val("SELECT MAX(id) FROM mr_mail_log"));
    const r2 = await mr.receive(await store(), poId, { location: "Block yard" }, [{ po_line_id: await lid("8\" Solid Block"), qty: 756 }, { po_line_id: await lid("10\" Solid Block"), qty: 630 }]);
    assert.match(r2.notice!, /Fully Delivered/);
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE id>? AND subject LIKE 'Part delivery%'", b4)), 0);
    const after = await recv.gateCheck(madar, [JVC], po.number);
    assert.ok(!after.open.some((p: any) => p.id === poId) && after.done.some((p: any) => p.id === poId), "a third truck: already fully received");
    assert.ok(!(await autoLib.deliveriesToExpect(madar, JVC)).some((p: any) => p.id === poId));
    await mr.poTransition(await coord(), poId, "closed");
  });

  console.log("\nAutomatic reminders");
  const auto = await import("../lib/automation");
  const expiryLib = await import("../lib/expiry");
  const { now: nowTs } = await import("../lib/time");
  const ago = (h: number) => nowTs(new Date(Date.now() - h * 3600_000));
  const mailsLike = async (pattern: string, since: number) =>
    (await all<any>("SELECT intended_to FROM mr_mail_log WHERE id>? AND subject LIKE ? ORDER BY intended_to", since, pattern)).map((m) => m.intended_to);
  const lastMail = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const runAuto = async () => await auto.runAutomation({ anyHour: true });

  let arid = 0;
  await step("approval waiting: reminder after 24 h to the approver, escalation after 48 h to purchase approver and admins, each once", async () => {
    await mr.saveSettings(await test(), { allow_self_approve: "0" });
    arid = (await mr.saveDraft(await eng(), null, header(), [{ description: "Waterproofing membrane", unit: "roll", qty: 4, est_price: 150 }])).id!;
    await mr.submitRequest(await eng(), arid);
    const ref = q.requestRef(await q.getRequest(arid, madar));
    assert.equal((await q.getRequest(arid, madar)).approval_sent_at, null, "no approval clock while waiting for the stock check");
    await mr.stockCheck(await store(), (await line(arid, 1)).id, { result: "auto" });
    assert.equal((await line(arid, 1)).status, "pending_approval");
    assert.ok((await q.getRequest(arid, madar)).approval_sent_at, "the approval clock starts with the approval email after the stock check");
    let m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [], "nothing before 24 hours");
    await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(25), arid);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [T], "the approver is reminded, never the requester");
    assert.ok((await q.history("request", arid)).some((h: any) => h.action === "Approval reminder sent"));
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Reminder — approval to buy still needed: ${ref}%`, m), [], "only once");
    await run("UPDATE mr_requests SET approval_sent_at=? WHERE id=?", ago(49), arid);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Escalated — approval overdue: ${ref}%`, m), ["admin@demo.local", "purchase@demo.local", T]);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Escalated — approval overdue: ${ref}%`, m), [], "escalated once");
  });
  await step("“to buy” with no PO: coordinators reminded after 2 days, once; raising the PO stops it", async () => {
    await mr.approve(await test(), arid, [{ line_id: (await line(arid, 1)).id, action: "approve" }]);
    assert.equal((await line(arid, 1)).status, "to_buy");
    const ref = q.requestRef(await q.getRequest(arid, madar));
    let m = await lastMail();
    await runAuto();
    assert.ok((await line(arid, 1)).to_buy_at, "clock started");
    assert.deepEqual(await mailsLike(`Reminder — still no PO: ${ref}%`, m), []);
    await run("UPDATE mr_request_lines SET to_buy_at=? WHERE id=?", ago(49), (await line(arid, 1)).id);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Reminder — still no PO: ${ref}%`, m), ["coordinator@demo.local"]);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Reminder — still no PO: ${ref}%`, m), [], "once");
  });
  await step("PO draft: saved without emails, not decidable; submitted, a request-only LPO goes to the supplier with no purchase approval", async () => {
    const d = await mr.createPo(await coord(), await poHeader(), [{ request_line_id: (await line(arid, 1)).id, qty: 4, unit_price: 140 }], true);
    const po = await q.getPo(d.id!, madar);
    assert.equal(po.status, "draft");
    assert.match(d.notice!, /saved as a draft/);
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE subject LIKE ?", `%${po.number}%`)), 0, "nobody emailed for a draft");
    await refuses(async () => await mr.decidePo(await buyer(), po.id, true, ""), /not waiting/);
    await mr.updatePo(await coord(), po.id, await poHeader({ notes: "Check price" }), [{ request_line_id: (await line(arid, 1)).id, qty: 4, unit_price: 135 }], true);
    assert.equal((await q.getPo(po.id, madar)).status, "draft");
    assert.match((await mr.submitPoDraft(await coord(), po.id)).notice!, new RegExp(`${po.number} submitted\\..*Mark sent to supplier`));
    assert.equal((await q.getPo(po.id, madar)).status, "approved");
    assert.equal(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE subject LIKE ?", `%Purchase approval needed: ${po.number}%`)), 0, "no purchase approval");
    assert.ok(Number(await val("SELECT COUNT(*) FROM mr_mail_log WHERE subject LIKE ?", `Local Purchase Order ${po.number}%`)) > 0, "LPO emailed to the supplier");
    await refuses(async () => await mr.decidePo(await buyer(), po.id, true, ""), /not waiting/);
    await refuses(async () => await mr.updatePo(await coord(), po.id, await poHeader(), [{ request_line_id: (await line(arid, 1)).id, qty: 4, unit_price: 135 }], true), /Only a draft/);
    await refuses(async () => await mr.submitPoDraft(await coord(), po.id), /Only a draft/);
    await mr.poTransition(await coord(), po.id, "cancelled");
    assert.equal((await line(arid, 1)).status, "to_buy", "cancelling the LPO puts the line back to Approved – raise LPO");
  });
  await step("“Ready to close”: store keeper and coordinators reminded after 24 h; closing stops it", async () => {
    const r = (await mr.saveDraft(await eng(), null, header(), [{ description: "Cement OPC 50kg", unit: "bag", qty: 1, est_price: 18 }])).id!;
    await mr.submitRequest(await eng(), r);
    await mr.stockCheck(await store(), (await line(r, 1)).id, { result: "auto" });
    await mr.issueLine(await store(), (await line(r, 1)).id, { location: "GF slab" });
    assert.equal(await status(r), "ready_to_close");
    const ref = q.requestRef(await q.getRequest(r, madar));
    let m = await lastMail();
    await runAuto();
    assert.ok((await q.getRequest(r, madar)).ready_since);
    assert.deepEqual(await mailsLike(`Ready to close: ${ref}%`, m), []);
    await run("UPDATE mr_requests SET ready_since=? WHERE id=?", ago(25), r);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Ready to close: ${ref}%`, m), ["coordinator@demo.local", "store@demo.local"]);
    await mr.closeRequest(await store(), r);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike(`Ready to close: ${ref}%`, m), []);
  });
  await step("expiry: in-stock batches expiring within 30 days are emailed once, oldest-expiring is issued first, issued stock drops out", async () => {
    const hdr = { site_id: JVC, supplier_id: await alnoor(), payment_terms: "Cash", vat_rate: 5 };
    const po = (await mr.createPo(await coord(), hdr, [{ description: "Tile adhesive", unit: "bag", qty: 10, unit_price: 12, has_expiry: "1" }])).id!;
    await mr.decidePo(await buyer(), po, true, "");
    const pl = (await q.getPoLines(po))[0];
    await mr.receive(await store(), po, { location: "Store room A" }, [{ po_line_id: pl.id, qty: 5, batch_date: daysFromToday(-60), expiry_date: daysFromToday(10) }]);
    await mr.receive(await store(), po, { location: "Store room A" }, [{ po_line_id: pl.id, qty: 5, batch_date: daysFromToday(-5), expiry_date: daysFromToday(200) }]);
    const adh = await item("Tile adhesive");
    const soon = (await expiryLib.expiringBatches(madar, 30)).filter((b) => b.item_id === adh);
    assert.equal(soon.length, 1);
    assert.equal(soon[0].qty_left, 5);
    const order = await expiryLib.issueOrder(madar, adh, JVC);
    assert.deepEqual(order.map((b) => b.expiry_date), [daysFromToday(10), daysFromToday(200)], "the batch expiring first is listed first");
    let m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike("Materials expiring soon%", m), ["coordinator@demo.local", "store@demo.local"]);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike("Materials expiring soon%", m), [], "each batch once");
    await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", madar, adh, JVC, "out", -7, "test issue", nowTs());
    assert.deepEqual((await expiryLib.expiringBatches(madar, 30)).filter((b) => b.item_id === adh), [], "3 bags left are from the newer batch");
    assert.equal((await expiryLib.issueOrder(madar, adh, JVC))[0].qty_left, 3);
  });
  await step("overdue tool escalates: whoever has it on the due date, the coordinator after 3 days, the admins after 7", async () => {
    const drill = (await mr.createItem(await coord(), { name: "Core drill", unit: "pcs", is_tool: "1" })).id!;
    await mr.stockMove(await store(), { item_id: drill, site_id: JVC, kind: "adjust", qty: 1, reason: "Opening stock" });
    const t = (await mr.saveDraft(await eng(), null, header({ type: "tool" }), [{ description: "Core drill", unit: "pcs", qty: 1, est_price: 900 }])).id!;
    await mr.submitRequest(await eng(), t);
    await mr.stockCheck(await store(), (await line(t, 1)).id, { result: "auto" });
    await mr.issueLine(await store(), (await line(t, 1)).id, { location: "Roof", expected_return: daysFromToday(2) });
    const lid = (await line(t, 1)).id;
    let m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike("Tool due back%", m), [], "not before the due date");
    await run("UPDATE mr_request_lines SET issued_at=? WHERE id=?", `${daysFromToday(-2)} 09:00:00`, lid); // two days have passed
    await run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(0), lid);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike("Tool due back today%", m), ["engineer@demo.local"]);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike("%tool%", m), [], "once per stage");
    await run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(-3), lid);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike("Escalated — tool 3 days overdue%", m), ["coordinator@demo.local", "engineer@demo.local"]);
    await run("UPDATE mr_request_lines SET expected_return=? WHERE id=?", daysFromToday(-7), lid);
    m = await lastMail();
    await runAuto();
    assert.deepEqual(await mailsLike("Escalated to admin — tool 7 days overdue%", m), ["admin@demo.local", "coordinator@demo.local", "engineer@demo.local", T]);
    assert.equal((await line(t, 1)).overdue_stage, 3);
    assert.ok((await q.history("request", t)).some((h: any) => h.action === "Overdue tool escalated to admin"));
    await mr.returnTool(await store(), lid, { condition: "good", photo: "ret-c1-t.jpg" });
  });
  await step("settings: reminder thresholds are saved, bad values refused, 0 switches a reminder off, company switch", async () => {
    await mr.saveSettings(await test(), { auto_approval_remind_hours: "12" });
    assert.equal(await auto.autoSetting(madar, "auto_approval_remind_hours"), 12);
    await refuses(async () => await mr.saveSettings(await test(), { auto_to_buy_days: "-1" }), /whole number/);
    await refuses(async () => await mr.saveSettings(await test(), { auto_to_buy_days: "1.5" }), /whole number/);
    await mr.saveSettings(await test(), { auto_approval_remind_hours: "24", auto_enabled: "0" });
    assert.equal(await auto.automationOn(madar), false);
    await run("UPDATE mr_requests SET approval_sent_at=?, approval_reminded_at=NULL WHERE id=?", ago(30), arid);
    const m = await lastMail();
    assert.deepEqual((await runAuto()).filter((x) => x.startsWith("Madar")), [], "switched off for this company");
    assert.equal(await lastMail(), m);
    await mr.saveSettings(await test(), { auto_enabled: "1" });
  });
  await step("weekly report: requests awaiting approval, what waits for this person, requests by age", async () => {
    const r = (await mr.saveDraft(await eng(), null, header(), [{ description: "Sand", unit: "bag", qty: 10, est_price: 7 }])).id!;
    await mr.submitRequest(await eng(), r);
    await mr.stockCheck(await store(), (await line(r, 1)).id, { result: "auto" });
    assert.equal((await line(r, 1)).status, "pending_approval");
    const html = await rep.reportHtml(madar, await uid(T));
    assert.match(html, /Waiting for your approval: <b>\d+<\/b> request/);
    assert.match(html, /Awaiting approval: <b>\d+<\/b> requests?\.</);
    assert.match(html, /Open requests by age/);
    assert.match(html, /0–2 days/);
    assert.ok((await rep.tiles(madar)).awaiting >= 1);
    assert.doesNotMatch(await rep.reportHtml(madar, await uid("store@demo.local")), /Waiting for your approval/, "only approvers get the personal line");
  });

  console.log("\nGoods Issue Note (GIN) and GPS check");
  const gin = await import("../lib/gin");
  const OTHER = (await q.sites(madar)).find((x) => x.id !== JVC)!.id;
  await step("GIN: ticked lines go out on one note; partial then full; transfer from another store; balance and sign-off", async () => {
    const spacers = (await mr.createItem(await coord(), { name: "Tile spacers", unit: "pcs" })).id!;
    const grout = (await mr.createItem(await coord(), { name: "Grout white", unit: "bag" })).id!;
    await mr.stockMove(await store(), { item_id: spacers, site_id: JVC, kind: "adjust", qty: 100, reason: "Opening" });
    await mr.stockMove(await store(), { item_id: grout, site_id: JVC, kind: "adjust", qty: 20, reason: "Opening" });
    await mr.stockMove(await coord(), { item_id: grout, site_id: OTHER, kind: "adjust", qty: 30, reason: "Opening" });
    const r = (await mr.saveDraft(await eng(), null, header(), [
      { description: "Tile spacers", unit: "pcs", qty: 10, est_price: 1 },
      { description: "Grout white", unit: "bag", qty: 5, est_price: 12 },
    ])).id!;
    await mr.submitRequest(await eng(), r);
    await mr.stockCheck(await store(), (await line(r, 1)).id, { result: "auto" });
    await mr.stockCheck(await store(), (await line(r, 2)).id, { result: "auto" });
    await refuses(async () => await mr.issueGin(await store(), { request_id: r, lines: [], location: "L2" }), /Tick at least one/);
    await refuses(async () => await mr.issueGin(await store(), { request_id: r, lines: [{ line_id: (await line(r, 1)).id }], location: "" }), /exact unit/);
    const one1 = await mr.issueGin(await store(), { request_id: r, location: "Level 2 bathrooms", department: "Finishing", received_by: "Ravi (foreman)",
      lines: [{ line_id: (await line(r, 1)).id, spec: "3 mm", remarks: "for wall tiles" }] });
    assert.match(one1.notice!, /Issued 10 pcs to Level 2 bathrooms\. GIN-JVC-\d{4}-\d{4} created/);
    const g1 = (await gin.ginsForRequest(r))[0];
    assert.equal(g1.issue_status, "partial", "line 2 is still open against the MRF");
    assert.equal(g1.received_by_name, "Ravi (foreman)");
    await refuses(async () => await mr.issueGin(await store(), { request_id: r, location: "X", lines: [{ line_id: (await line(r, 1)).id }] }), /In Stock or Delivered/);
    const jvcGrout = await q.balance(grout, JVC);
    await mr.issueGin(await coord(), { request_id: r, location: "Level 2 bathrooms", source_site_id: OTHER, transfer_note: "TN-7", lines: [{ line_id: (await line(r, 2)).id }] });
    const g2 = (await gin.ginsForRequest(r))[1];
    assert.equal(g2.issue_status, "full");
    assert.equal(g2.source_site_id, OTHER);
    assert.equal(await q.balance(grout, OTHER), 25, "came out of the other store");
    assert.equal(await q.balance(grout, JVC), jvcGrout, "this site's store untouched");
    assert.equal(await status(r), "ready_to_close");
    const html = await gin.ginHtml(g1.id, madar);
    for (const t of ["GOODS ISSUE NOTE (GIN)", g1.number, "Tile spacers", "3 mm", "for wall tiles", "Partial Issue (balance open against MRF)", "Ravi (foreman)", "Finishing"]) assert.ok(html.includes(t), t);
    assert.ok((await gin.ginHtml(g2.id, madar)).includes("TN-7"));
    await refuses(async () => await mr.signGin(await store(), g1.id, "verify"), /coordinator/);
    await mr.signGin(await coord(), g1.id, "verify");
    await refuses(async () => await mr.signGin(await coord(), g1.id, "verify"), /Already verified/);
    await refuses(async () => await mr.signGin(await coord(), g1.id, "authorise"), /Owner\/Admin/);
    await mr.signGin(await test(), g1.id, "authorise");
    assert.ok((await gin.ginHtml(g1.id, madar)).includes("Authorised in the app"));
    assert.ok(Number(await val("SELECT COUNT(*) FROM mr_gins WHERE company_id=?", madar)) > 2, "the one-line issue path makes GINs too");
  });
  await step("GPS: a site gets a map pin; receiving on site passes, far away needs a reason, no GPS is allowed and marked; rough readings are not confirmed", async () => {
    const st = (await one<any>("SELECT * FROM mr_sites WHERE id=?", JVC))!;
    const base = { code: st.code, name: st.name, kind: st.kind, store_name: st.store_name, project_ref: st.project_ref, active: "1" };
    await refuses(async () => await mr.saveSite(await test(), JVC, { ...base, lat: "abc", lng: "55.2" }), /Map location/);
    await refuses(async () => await mr.saveSite(await test(), JVC, { ...base, lat: "25.06", lng: "55.2", radius_m: "5" }), /between 30 and 5000/);
    await mr.saveSite(await test(), JVC, { ...base, lat: "25.0600, 55.2000", lng: "", radius_m: "250" });
    const pin = (await one<any>("SELECT lat, lng, radius_m FROM mr_sites WHERE id=?", JVC))!;
    assert.deepEqual([pin.lat, pin.lng, pin.radius_m], [25.06, 55.2, 250], "pasted “lat, lng” is split");
    const hdr = { site_id: JVC, supplier_id: await alnoor(), payment_terms: "Cash", vat_rate: 5 };
    const po = (await mr.createPo(await coord(), hdr, [{ description: "Silicone sealant", unit: "pcs", qty: 30, unit_price: 9 }])).id!;
    await mr.decidePo(await buyer(), po, true, "");
    const pl = (await q.getPoLines(po))[0].id;
    const grn = async () => (await one<any>("SELECT * FROM mr_grns WHERE po_id=? ORDER BY id DESC", po))!;
    await mr.receive(await store(), po, { location: "Store A", gps: { lat: "25.0605", lng: "55.2003", accuracy: "15" } }, [{ po_line_id: pl, qty: 10 }]);
    assert.equal((await grn()).gps_check, "on_site");
    assert.ok((await grn()).gps_distance_m < 100);
    await refuses(async () => await mr.receive(await store(), po, { location: "Store A", gps: { lat: "25.2000", lng: "55.3000", accuracy: "10" } }, [{ po_line_id: pl, qty: 10 }]), /km from .* \(allowed 250 m\)/);
    await mr.receive(await store(), po, { location: "Main yard", gps: { lat: "25.2000", lng: "55.3000", accuracy: "10", reason: "Unloaded at the main yard" } }, [{ po_line_id: pl, qty: 10 }]);
    assert.equal((await grn()).gps_check, "away");
    assert.equal((await grn()).gps_reason, "Unloaded at the main yard");
    assert.ok((await q.history("po", po)).some((h: any) => h.action === "Received away from the site"));
    await mr.receive(await store(), po, { location: "Store A" }, [{ po_line_id: pl, qty: 10 }]);
    assert.equal((await grn()).gps_check, "none");
    // accuracy is allowed for: 320 m away with ±100 m could be inside 250 m
    const near = { lat: String(25.06 + 320 / 111320), lng: "55.2", accuracy: "100" };
    const sil = await item("Silicone sealant");
    const r = (await mr.saveDraft(await eng(), null, header(), [{ description: "Silicone sealant", unit: "pcs", qty: 2, est_price: 9 }])).id!;
    await mr.submitRequest(await eng(), r);
    await mr.stockCheck(await store(), (await line(r, 1)).id, { result: "auto" });
    assert.ok(sil);
    await mr.issueGin(await store(), { request_id: r, location: "Kitchen", gps: near, lines: [{ line_id: (await line(r, 1)).id }] });
    assert.equal((await gin.ginsForRequest(r))[0].gps_check, "on_site");
    // a rough (Wi-Fi/computer) reading never counts as confirmed, and the reading time is kept in Dubai time
    const geo = await import("../lib/geo");
    const stop = (m: string): never => { throw new Error(m); };
    const rough = geo.checkGps(pin as any, { lat: "25.06", lng: "55.2", accuracy: "2843", at: "2026-12-19T08:03:55.301Z" }, stop);
    assert.equal(rough.check, "approx");
    assert.equal(rough.at, "2026-12-19 12:03:55");
    assert.match(geo.gpsText({ gps_check: "approx", gps_accuracy: 2843 }), /±2\.8 km.*not confirmed/);
  });

  await step("latest activity: today, this week (from Monday), this month, all, chosen dates; pages reach everything", async () => {
    const { activity, activityRange } = await import("../lib/activity");
    const on = "2026-12-20"; // a Sunday
    assert.deepEqual(activityRange({ act: "today" }, on), { period: "today", from: on, to: on });
    assert.equal(activityRange({ act: "week" }, on).from, "2026-12-14");
    assert.equal(activityRange({ act: "week" }, "2026-12-21").from, "2026-12-21", "a Monday starts its own week");
    assert.equal(activityRange({ act: "month" }, on).from, "2026-12-01");
    assert.equal(activityRange({}, on).period, "all");
    assert.deepEqual(activityRange({ act: "dates", afrom: "2026-12-09", ato: "2026-12-02" }, on), { period: "dates", from: "2026-12-02", to: "2026-12-09" }, "swapped dates are put right");
    assert.equal(activityRange({ act: "dates", afrom: "rubbish" }, on).period, "all");
    for (const [at, action] of [["2020-02-01 23:59:59", "d1 late"], ["2020-02-02 00:00:00", "d2 first"], ["2020-02-02 23:59:59", "d2 last"], ["2020-02-03 00:00:00", "d3 first"]])
      await run("INSERT INTO mr_history (company_id, entity, entity_id, ref, action, created_at) VALUES (?,?,?,?,?,?)", madar, "settings", null, "x", action, at);
    assert.deepEqual((await activity(madar, { from: "2020-02-02", to: "2020-02-02" })).rows.map((h) => h.action), ["d2 last", "d2 first"], "a day is midnight to midnight");
    const first = await activity(madar, { from: "", to: "" });
    assert.ok(first.pages > 1);
    const ids = new Set<number>();
    for (let i = 1; i <= first.pages; i++) for (const h of (await activity(madar, { from: "", to: "" }, i)).rows) ids.add(h.id);
    assert.equal(ids.size, first.total);
    assert.equal((await activity(madar, { from: "", to: "" }, 9999)).page, first.pages);
    const { movements } = await import("../lib/activity");
    const every = { from: "", to: "" };
    const ledger = async (tool: number) => Number(await val("SELECT COUNT(*) FROM mr_stock_ledger l JOIN mr_items i ON i.id=l.item_id WHERE l.company_id=? AND i.is_tool=?", madar, tool));
    assert.ok(await ledger(0) > 0 && await ledger(1) > 0);
    assert.equal((await movements(madar, false, every)).total, await ledger(0), "All reaches every material movement");
    assert.equal((await movements(madar, true, every)).total, await ledger(1), "tools are listed separately");
    const mat = Number(await val("SELECT id FROM mr_items WHERE company_id=? AND is_tool=0 LIMIT 1", madar));
    await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, reason, created_at) VALUES (?,?,?,?,?,?,?)", madar, mat, JVC, "adjust", 0, "old one", "2020-02-02 23:59:59");
    assert.deepEqual((await movements(madar, false, { from: "2020-02-02", to: "2020-02-02" })).rows.map((m) => m.reason), ["old one"]);
    assert.equal((await movements(madar, false, { from: "2020-02-03", to: "2020-02-04" })).total, 0);
  });

  await step("progress: each status points at its step; buying steps (approve, LPO, pay, receive) only when something is bought; stopped requests have none", () => {
    const at = (status: string, bought = false, poWaiting = false, unpaid = false) => { const p = q.requestProgress(status, { bought, poWaiting, unpaid })!; return [p.at, p.steps.length, p.next]; };
    assert.deepEqual(q.requestProgress("draft", { bought: true, poWaiting: false })!.steps.map((s) => s.key), ["submit", "stock", "approve", "buy", "pay", "receive", "issue", "close"]);
    assert.deepEqual(q.requestProgress("draft", { bought: false, poWaiting: false })!.steps.map((s) => s.key), ["submit", "stock", "issue", "close"], "all in stock: no approval, LPO, payment or receiving");
    assert.deepEqual(q.requestProgress("draft", { bought: true, poWaiting: false })!.steps.map((s) => s.label),
      ["Submitted", "Stock checked", "Approved to buy", "LPO sent to supplier", "Paid", "Received", "Issued to site (stock out)", "Closed"]);
    assert.deepEqual(at("draft"), [0, 4, "Submit for stock check"]);
    assert.deepEqual(at("approved_stock_check"), [1, 4, "Stock check"]);
    assert.deepEqual(at("in_stock"), [2, 4, "Issue to site (takes it out of stock)"]);
    assert.deepEqual(at("pending_approval", true), [2, 8, "Approval to buy"]);
    assert.deepEqual(at("to_buy", true), [3, 8, "Raise LPO"]);
    assert.deepEqual(at("po_raised", true, true), [3, 8, "Raise LPO"], "the LPO still waits for approval or for being sent");
    assert.deepEqual(at("po_raised", true, false, true), [4, 8, "Proforma invoice & payment"], "sent, Accounts has not paid");
    assert.deepEqual(at("po_raised", true), [5, 8, "Delivery"], "paid: waiting for the goods");
    assert.deepEqual(at("partially_delivered", true), [5, 8, "Delivery"]);
    assert.deepEqual(at("delivered", true), [6, 8, "Issue to site (takes it out of stock)"]);
    assert.deepEqual(at("tools_out"), [3, 4, "Tool return"]);
    assert.deepEqual(at("ready_to_close", true), [7, 8, "Close request"]);
    assert.deepEqual(at("closed", true), [8, 8, ""]);
    assert.deepEqual(at("closed"), [4, 4, ""]);
    assert.equal(q.requestProgress("rejected", { bought: false, poWaiting: false }), null);
    assert.equal(q.requestProgress("cancelled", { bought: true, poWaiting: false }), null);
  });

  await step("delete a user for good: no records = gone; with records = only the name stays; email free again; never yourself", async () => {
    const make = async (n: string) => (await mr.createUser(await test(), { name: n, email: "leaver@demo.local", password: "secret12", phone: "0501234567", pages: ["stock"] })).id!;
    const a = await make("Leaver One");
    await refuses(async () => await mr.deleteUser(await store(), a), /Only Owner\/Admin/);
    await refuses(async () => await mr.deleteUser(await test(), await uid(T)), /cannot delete yourself/);
    await mr.addRole(await test(), a, "accounts");
    assert.equal((await mr.userFootprint(a)).hasRecords, false);
    await mr.deleteUser(await test(), a);
    assert.equal(await val("SELECT COUNT(*) FROM users WHERE id=?", a), 0);
    assert.equal(await val("SELECT (SELECT COUNT(*) FROM mr_roles WHERE user_id=?)+(SELECT COUNT(*) FROM user_pages WHERE user_id=?)", a, a), 0);
    const b = await make("Leaver Two"); // same email again
    const r = (await mr.saveDraft({ cid: madar, who: (await q.loadWho(b, madar))! }, null, header(), [{ description: "Gypsum board", unit: "pcs", qty: 1, est_price: 5 }])).id!;
    await mr.addRole(await test(), b, "reports");
    const f = await mr.userFootprint(b);
    assert.ok(f.hasRecords && f.open === 1);
    await mr.deleteUser(await test(), b);
    assert.match((await val<string>("SELECT email FROM users WHERE id=?", b))!, /@deleted\.invalid$/);
    assert.equal(await q.loadWho(b, madar), null, "cannot sign in or use email links");
    assert.equal((await q.getRequest(r, madar)).requester_name, "Leaver Two", "the old request still opens and shows the name");
    await refuses(async () => await mr.setUserActive(await test(), b, true), /not found/);
    await refuses(async () => await mr.setPassword(await test(), b, "secret12"), /not found/);
    await refuses(async () => await mr.deleteUser(await test(), b), /not found/);
    await mr.submitRequest(await test(), r); // a manager can still finish their request
    await mr.stockCheck(await test(), (await line(r, 1)).id, { result: "auto" });
    await mr.approve(await test(), r, [{ line_id: (await line(r, 1)).id, action: "approve" }]);
    assert.equal((await line(r, 1)).status, "to_buy");
    await mr.deleteUser(await test(), await make("Leaver Three"));
  });

  console.log(`\nAll ${passed} checks passed.\n`);
  await finish();
}

main().catch(async (e) => {
  console.error(e);
  await finish();
  process.exit(1);
});
