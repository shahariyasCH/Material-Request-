// Suppliers: lib/suppliers.ts (list, detail, spend, price history) and the supplier rules in lib/mr.ts
// (options across companies, copying, create, save with history, active/inactive).
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import * as sup from "../../lib/suppliers";
import { all, one, run, val } from "../../lib/db";

async function refuses(fn: () => unknown, re: RegExp) {
  await assert.rejects(async () => { await fn(); }, (e: unknown) => {
    if (!(e instanceof q.MrError)) throw e;
    assert.match(e.message, re);
    return true;
  });
}

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => {
  await freshDb();
  H = await helpers();
});
const supId = async (name: string, cid = H.madar) => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name=?", cid, name));
const ALNOOR = "Al Noor Building Materials LLC";

// ---------------------------------------------------------------- supplierOptions / supplierIntoCompany
test("supplierOptions: own active suppliers by name; other construction companies grouped; repeated names once", async () => {
  const o = await mr.supplierOptions(H.madar);
  assert.deepEqual(o.mine.map((s: any) => s.name), [ALNOOR, "Gulf Steel Trading"]);
  assert.deepEqual(Object.keys(o.groups), ["AL MANKHOOL"]);
  assert.deepEqual(o.groups["AL MANKHOOL"].map((s: any) => s.name), ["Emirates Tools & Hardware"]);
  assert.equal(o.groups["AL MANKHOOL"][0].company, "AL MANKHOOL");
  // repeated names (any case / spaces) across other companies shown once
  const taj = await H.company("TAJ ALSULTAN");
  await run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?,?,?)", taj, "  emirates tools & hardware ", "2026-01-01");
  await run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?,?,?)", taj, "Taj Only Supplies", "2026-01-01");
  const o2 = await mr.supplierOptions(H.madar);
  assert.deepEqual(o2.groups["TAJ ALSULTAN"].map((s: any) => s.name), ["Taj Only Supplies"]);
});

test("supplierOptions: inactive suppliers and inactive / non-construction companies are left out", async () => {
  await mr.setSupplierActive(await H.coord(), await supId("Gulf Steel Trading"), false);
  assert.deepEqual((await mr.supplierOptions(H.madar)).mine.map((s: any) => s.name), [ALNOOR]);
  const mank = await H.company("AL MANKHOOL");
  await run("UPDATE companies SET active=0 WHERE id=?", mank);
  assert.deepEqual((await mr.supplierOptions(H.madar)).groups, {});
  await run("UPDATE companies SET active=1, is_construction=0 WHERE id=?", mank);
  assert.deepEqual((await mr.supplierOptions(H.madar)).groups, {});
  await run("UPDATE companies SET is_construction=1 WHERE id=?", mank);
  await run("UPDATE co_suppliers SET active=0 WHERE company_id=?", mank);
  assert.deepEqual((await mr.supplierOptions(H.madar)).groups, {});
});

test("supplierIntoCompany: own supplier returned as is; another company's is copied once; same name reused", async () => {
  const own = await supId(ALNOOR);
  assert.equal(await mr.supplierIntoCompany(await H.coord(), own), own);
  const mank = await H.company("AL MANKHOOL");
  const eth = await supId("Emirates Tools & Hardware", mank);
  const before = Number(await val("SELECT COUNT(*) FROM co_suppliers WHERE company_id=?", H.madar));
  const copy = await mr.supplierIntoCompany(await H.coord(), eth);
  assert.notEqual(copy, eth);
  const c = await one<any>("SELECT * FROM co_suppliers WHERE id=?", copy);
  const src = await one<any>("SELECT * FROM co_suppliers WHERE id=?", eth);
  assert.equal(c.company_id, H.madar);
  for (const k of ["name", "phone", "email", "address", "trn", "contact_person"]) assert.equal(c[k], src[k], k);
  assert.equal(await mr.supplierIntoCompany(await H.coord(), eth), copy, "second pick reuses the copy");
  assert.equal(Number(await val("SELECT COUNT(*) FROM co_suppliers WHERE company_id=?", H.madar)), before + 1);
  // a name that already exists here (Al Noor exists in both) → the local one
  assert.equal(await mr.supplierIntoCompany(await H.coord(), await supId(ALNOOR, mank)), own);
  await refuses(async () => await mr.supplierIntoCompany(await H.coord(), 99999), /Supplier not found/);
  assert.ok((await all<any>("SELECT * FROM mr_history WHERE action='Supplier copied from another company'")).length === 1);
});

test("supplierIntoCompany copies the trade licence, categories and bank account too", async () => {
  const mank = await H.company("AL MANKHOOL");
  const eth = await supId("Emirates Tools & Hardware", mank);
  await run("UPDATE co_suppliers SET trade_licence='TL-1', categories='Tools', bank_account='IBAN: AE22' WHERE id=?", eth);
  const copy = await one<any>("SELECT * FROM co_suppliers WHERE id=?", await mr.supplierIntoCompany(await H.coord(), eth));
  assert.equal(copy.trade_licence, "TL-1");
  assert.equal(copy.categories, "Tools");
  assert.equal(copy.bank_account, "IBAN: AE22");
});

// ---------------------------------------------------------------- createSupplier
test("createSupplier: PO editors only; name required; same name (any case, spaces) returns the existing one", async () => {
  for (const c of [await H.eng(), await H.store(), await H.acc()]) await refuses(async () => await mr.createSupplier(c, { name: "X" }), /You cannot add suppliers/);
  await refuses(async () => await mr.createSupplier(await H.coord(), { name: "  " }), /Supplier name is required/);
  assert.equal(await mr.createSupplier(await H.coord(), { name: "  al noor building materials llc " }), await supId(ALNOOR));
  const id = await mr.createSupplier(await H.buyer(), { name: " New Trading ", phone: " 04 1 ", email: "a@b.co", trn: "100" });
  const s = await one<any>("SELECT * FROM co_suppliers WHERE id=?", id);
  assert.equal(s.name, "New Trading");
  assert.equal(s.phone, "04 1");
  assert.equal(s.company_id, H.madar);
  assert.equal(s.active, 1);
});

// ---------------------------------------------------------------- saveSupplier
test("saveSupplier: who may change suppliers", async () => {
  for (const c of [await H.eng(), await H.store(), await H.acc()]) await refuses(async () => await mr.saveSupplier(c, null, { name: "X" }), /You cannot change suppliers/);
  // Settings access alone is enough
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, await H.uid("accounts@demo.local"), "settings", null, "2026-01-01");
  assert.ok((await mr.saveSupplier(await H.acc(), null, { name: "By Settings" })).id);
});

test("saveSupplier: name required, email checked, duplicate names refused (case and spaces ignored)", async () => {
  await refuses(async () => await mr.saveSupplier(await H.coord(), null, { name: "" }), /Supplier name is required/);
  await refuses(async () => await mr.saveSupplier(await H.coord(), null, { name: "A", email: "not-an-email" }), /That email address does not look right/);
  await refuses(async () => await mr.saveSupplier(await H.coord(), null, { name: "A", email: "a@b" }), /does not look right/);
  await refuses(async () => await mr.saveSupplier(await H.coord(), null, { name: " AL NOOR building materials llc " }), /A supplier called “AL NOOR building materials llc” already exists/);
  await refuses(async () => await mr.saveSupplier(await H.coord(), await supId("Gulf Steel Trading"), { name: ALNOOR }), /already exists/);
  // the same name in another company is fine
  const mank = await H.company("AL MANKHOOL");
  assert.ok((await mr.saveSupplier(await H.ctx("coordinator@demo.local", mank), null, { name: "Gulf Steel Trading" })).id);
});

test("saveSupplier: add, then edit — each changed field logged with old and new; no change → nothing logged", async () => {
  const r = await mr.saveSupplier(await H.coord(), null, { name: "Dubai Tools Trading", phone: "04 111 2222", trade_licence: "TL-778", categories: "Power tools" });
  assert.equal(r.notice, "Dubai Tools Trading added.");
  const id = r.id!;
  assert.deepEqual((await q.history("supplier", id)).map((h: any) => h.action), ["Supplier added"]);
  const same = { name: "Dubai Tools Trading", phone: "04 111 2222", trade_licence: "TL-778", categories: "Power tools" };
  assert.equal((await mr.saveSupplier(await H.coord(), id, same)).notice, "Nothing changed.");
  const r2 = await mr.saveSupplier(await H.coord(), id, { ...same, phone: "04 111 3333", email: "x@y.ae", categories: "" });
  assert.equal(r2.notice, "Supplier saved.");
  const h = (await q.history("supplier", id)).slice(1);
  assert.deepEqual(h.map((x: any) => [x.action, x.field, x.old_value, x.new_value]), [
    ["Phone changed", "phone", "04 111 2222", "04 111 3333"],
    ["Email changed", "email", "", "x@y.ae"],
    ["Items / categories supplied changed", "categories", "Power tools", ""],
  ]);
  const s = await one<any>("SELECT * FROM co_suppliers WHERE id=?", id);
  assert.equal(s.phone, "04 111 3333");
  assert.equal(s.categories, "");
  // renaming to its own name in another case is allowed (not a clash with itself)
  await mr.saveSupplier(await H.coord(), id, { ...same, phone: "04 111 3333", email: "x@y.ae", categories: "", name: "DUBAI TOOLS TRADING" });
  assert.equal((await one<any>("SELECT name FROM co_suppliers WHERE id=?", id)).name, "DUBAI TOOLS TRADING");
});

test("saveSupplier: a supplier of another company is not found", async () => {
  const mank = await H.company("AL MANKHOOL");
  await refuses(async () => await mr.saveSupplier(await H.coord(), await supId("Emirates Tools & Hardware", mank), { name: "Hijack" }), /Supplier not found/);
});

// ---------------------------------------------------------------- setSupplierActive
test("setSupplierActive: permission, company, notice, history", async () => {
  const id = await supId("Gulf Steel Trading");
  await refuses(async () => await mr.setSupplierActive(await H.eng(), id, false), /You cannot change suppliers/);
  await refuses(async () => await mr.setSupplierActive(await H.coord(), await supId("Emirates Tools & Hardware", await H.company("AL MANKHOOL")), false), /Supplier not found/);
  assert.equal((await mr.setSupplierActive(await H.coord(), id, false)).notice, "Gulf Steel Trading is inactive: it is no longer offered on new POs.");
  assert.equal((await one<any>("SELECT active FROM co_suppliers WHERE id=?", id)).active, 0);
  assert.equal((await mr.setSupplierActive(await H.coord(), id, true)).notice, "Gulf Steel Trading is active again.");
  assert.deepEqual((await q.history("supplier", id)).map((h: any) => h.action), ["Supplier made inactive", "Supplier made active"]);
});

// ---------------------------------------------------------------- supplierList / supplierDetail
const alnoor = async () => await supId(ALNOOR);
const hdr = async (o: Record<string, unknown> = {}) => ({ site_id: await H.site("JVC"), supplier_id: await alnoor(), ...o });
async function poWith(lines: any[], o: Record<string, unknown> = {}, until: "pending" | "approved" | "received" | "rejected" | "cancelled" | "draft" = "approved") {
  const id = (await mr.createPo(await H.coord(), await hdr(o), lines, until === "draft")).id!;
  if (until === "rejected") await mr.decidePo(await H.buyer(), id, false, "no");
  if (until === "cancelled") await mr.poTransition(await H.coord(), id, "cancelled");
  if (until === "approved" || until === "received") await mr.decidePo(await H.buyer(), id, true, "");
  if (until === "received") await mr.receive(await H.store(), id, { location: "Gate" }, (await q.getPoLines(id)).map((l: any) => ({ po_line_id: l.id, qty: l.qty })));
  return id;
}

test("supplierList: a supplier with no POs has 0 POs, 0 spend, no dates; inactive listed last", async () => {
  await mr.setSupplierActive(await H.coord(), await alnoor(), false);
  const rows = await sup.supplierList(H.madar);
  assert.deepEqual(rows.map((r: any) => r.name), ["Gulf Steel Trading", ALNOOR]);
  const g = rows[0];
  assert.equal(g.pos, 0);
  assert.equal(g.spend, 0);
  assert.equal(g.last_quote, null);
  assert.equal(g.last_delivery, null);
  const mk = await H.company("AL MANKHOOL");
  assert.ok((await sup.supplierList(mk)).every((r: any) => r.company_id === mk));
});

test("supplierList / supplierDetail: PO count leaves out cancelled; spend counts only decided POs, with VAT", async () => {
  await poWith([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }], { vat_rate: 5 }, "approved"); // 50 + 2.5
  await poWith([{ description: "Helmets", unit: "pcs", qty: 4, unit_price: 25 }], { vat_rate: 0 }, "received"); // 100
  await poWith([{ description: "A", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "pending");
  await poWith([{ description: "B", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "rejected");
  await poWith([{ description: "C", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "draft");
  await poWith([{ description: "D", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "cancelled");
  const alnoorId = await alnoor();
  const row = (await sup.supplierList(H.madar)).find((r: any) => r.id === alnoorId);
  assert.equal(row.pos, 5, "cancelled not counted; draft, pending and rejected are");
  assert.ok(Math.abs(row.spend - 152.5) < 1e-9, `spend ${row.spend}`);
  const d = (await sup.supplierDetail(H.madar, await alnoor()))!;
  assert.ok(Math.abs(d.spend - 152.5) < 1e-9, `detail spend ${d.spend}`);
  assert.equal(d.pos.length, 6, "the detail lists every PO, cancelled too");
  assert.equal(d.pos.find((p: any) => p.vat_rate === 0).total, 100);
  assert.equal(d.prices.length, 5, "price history leaves out cancelled POs");
  assert.ok(!d.prices.some((p: any) => p.description === "D"));
  assert.equal(d.grns.length, 1);
  assert.equal(d.grns[0].received_by_name, "Store Keeper (demo)");
  assert.equal(d.lastDelivery, d.grns[0].created_at);
  assert.equal(row.last_delivery, d.grns[0].created_at);
});

test("supplierDetail: last quote is the quotation date when given, else the PO date; history covers supplier and its POs", async () => {
  const a = await poWith([{ description: "Gloves", unit: "pair", qty: 1, unit_price: 5 }], { quotation_ref: "Q-1", quotation_date: "2099-01-31" });
  await poWith([{ description: "Gloves", unit: "pair", qty: 1, unit_price: 4 }]);
  const d = (await sup.supplierDetail(H.madar, await alnoor()))!;
  assert.equal(d.lastQuote, "2099-01-31");
  const alnoorId = await alnoor();
  assert.equal((await sup.supplierList(H.madar)).find((r: any) => r.id === alnoorId).last_quote, "2099-01-31");
  const quoted = d.prices.find((p: any) => p.quotation_ref === "Q-1");
  assert.equal(quoted.quote_date, "2099-01-31");
  assert.equal(quoted.po_id, a);
  const unquoted = d.prices.find((p: any) => !p.quotation_ref);
  assert.match(unquoted.quote_date, /^\d{4}-\d{2}-\d{2}$/);
  const cur = await one<any>("SELECT * FROM co_suppliers WHERE id=?", await alnoor());
  await mr.saveSupplier(await H.coord(), await alnoor(), { ...cur, phone: "1" });
  const acts = d.history.map((h: any) => h.action);
  assert.ok(acts.includes("PO raised") && acts.includes("Purchase approved"));
  const acts2 = (await sup.supplierDetail(H.madar, await alnoor()))!.history.map((h: any) => `${h.entity}:${h.action}`);
  assert.equal(acts2[0], "supplier:Phone changed", "newest first");
});

test("supplierDetail: null for a supplier of another company or unknown id", async () => {
  assert.equal(await sup.supplierDetail(H.madar, await supId("Emirates Tools & Hardware", await H.company("AL MANKHOOL"))), null);
  assert.equal(await sup.supplierDetail(H.madar, 99999), null);
});

test("supplier spend with decimals: list and detail agree", async () => {
  await poWith([{ description: "Bolts", unit: "box", qty: 3, unit_price: 0.1 }, { description: "Nuts", unit: "box", qty: 7, unit_price: 1.15 }], { vat_rate: 5 });
  const alnoorId = await alnoor();
  const row = (await sup.supplierList(H.madar)).find((r: any) => r.id === alnoorId);
  const d = (await sup.supplierDetail(H.madar, await alnoor()))!;
  const expected = (0.3 + 8.05) * 1.05; // 8.7675
  assert.ok(Math.abs(row.spend - expected) < 1e-9);
  assert.ok(Math.abs(d.spend - expected) < 1e-9);
});

// ---------------------------------------------------------------- bank account
test("supplier bank account: purchasing, settings and Accounts see it; store keepers and engineers never", async () => {
  assert.equal(q.canSeeBank((await H.coord()).who), true);
  assert.equal(q.canSeeBank((await H.buyer()).who), true);
  assert.equal(q.canSeeBank((await H.test()).who), true);
  assert.equal(q.canSeeBank({ ...(await H.store()).who, pages: ["accounts"] }), true); // the Accounts page ticked
  assert.equal(q.canSeeBank((await H.store()).who), false);
  assert.equal(q.canSeeBank((await H.eng()).who), false);
});

test("supplier bank account: saved and changed; history says it changed but never shows the details; kept when the form has no bank box", async () => {
  const c = await H.coord();
  const r = { id: (await mr.saveSupplier(c, null, { name: "Bank Test LLC", bank_account: "Bank: ENBD\nIBAN: AE07 0000 1111" })).id! };
  assert.equal(await val("SELECT bank_account FROM co_suppliers WHERE id=?", r.id), "Bank: ENBD\nIBAN: AE07 0000 1111");
  await mr.saveSupplier(c, r.id, { name: "Bank Test LLC", bank_account: "IBAN: AE99 2222" });
  assert.equal(await val("SELECT bank_account FROM co_suppliers WHERE id=?", r.id), "IBAN: AE99 2222");
  const h = await all<any>("SELECT * FROM mr_history WHERE entity='supplier' AND entity_id=? ORDER BY id", r.id);
  assert.ok(h.some((x) => x.action === "Bank account changed"));
  assert.ok(!JSON.stringify(h).includes("AE99") && !JSON.stringify(h).includes("AE07"));
  // A save without the bank box (null: the field was not on the form) keeps it.
  await mr.saveSupplier(c, r.id, { name: "Bank Test LLC", phone: "0501234567", bank_account: null });
  assert.equal(await val("SELECT bank_account FROM co_suppliers WHERE id=?", r.id), "IBAN: AE99 2222");
  // An empty box clears it.
  await mr.saveSupplier(c, r.id, { name: "Bank Test LLC", phone: "0501234567", bank_account: "" });
  assert.equal(await val("SELECT bank_account FROM co_suppliers WHERE id=?", r.id), null);
});


// ---------------------------------------------------------------- Owner/Admin after the account is made
test("setUserAdmin: Owner/Admin can make someone Owner/Admin and take it away; never themselves; always one left", async () => {
  const admin = await H.test();
  const eng = await H.uid("engineer@demo.local");
  await refuses(async () => await mr.setUserAdmin(await H.coord(), eng, true), /Only Owner\/Admin/);
  await mr.setUserAdmin(admin, eng, true);
  assert.equal((await q.loadWho(eng, H.madar))!.isAdmin, true);
  assert.ok(await val("SELECT 1 FROM mr_history WHERE action='Made Owner/Admin'"));
  await mr.setUserAdmin(admin, eng, false);
  assert.equal((await q.loadWho(eng, H.madar))!.isAdmin, false);
  await refuses(async () => await mr.setUserAdmin(admin, admin.who.id, false), /cannot remove Owner\/Admin from yourself/);
  // The last active Owner/Admin cannot lose it (here: the others are made plain users first).
  await run("UPDATE users SET is_admin=0 WHERE id<>?", admin.who.id);
  await mr.setUserAdmin(admin, eng, true);
  await run("UPDATE users SET active=0 WHERE id=?", admin.who.id);
  await refuses(async () => await mr.setUserAdmin({ ...admin, who: (await q.loadWho(eng, H.madar))! }, eng, false), /cannot remove Owner\/Admin from yourself/);
});
