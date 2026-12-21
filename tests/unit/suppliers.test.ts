// Suppliers: lib/suppliers.ts (list, detail, spend, price history) and the supplier rules in lib/mr.ts
// (options across companies, copying, create, save with history, active/inactive).
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import * as sup from "../../lib/suppliers";
import { all, one, run, val } from "../../lib/db";

function refuses(fn: () => unknown, re: RegExp) {
  assert.throws(fn, (e: unknown) => {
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
const supId = (name: string, cid = H.madar) => Number(val("SELECT id FROM co_suppliers WHERE company_id=? AND name=?", cid, name));
const ALNOOR = "Al Noor Building Materials LLC";

// ---------------------------------------------------------------- supplierOptions / supplierIntoCompany
test("supplierOptions: own active suppliers by name; other construction companies grouped; repeated names once", () => {
  const o = mr.supplierOptions(H.madar);
  assert.deepEqual(o.mine.map((s: any) => s.name), [ALNOOR, "Gulf Steel Trading"]);
  assert.deepEqual(Object.keys(o.groups), ["AL MANKHOOL"]);
  assert.deepEqual(o.groups["AL MANKHOOL"].map((s: any) => s.name), ["Emirates Tools & Hardware"]);
  assert.equal(o.groups["AL MANKHOOL"][0].company, "AL MANKHOOL");
  // repeated names (any case / spaces) across other companies shown once
  const taj = H.company("TAJ ALSULTAN");
  run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?,?,?)", taj, "  emirates tools & hardware ", "2026-01-01");
  run("INSERT INTO co_suppliers (company_id, name, created_at) VALUES (?,?,?)", taj, "Taj Only Supplies", "2026-01-01");
  const o2 = mr.supplierOptions(H.madar);
  assert.deepEqual(o2.groups["TAJ ALSULTAN"].map((s: any) => s.name), ["Taj Only Supplies"]);
});

test("supplierOptions: inactive suppliers and inactive / non-construction companies are left out", () => {
  mr.setSupplierActive(H.coord(), supId("Gulf Steel Trading"), false);
  assert.deepEqual(mr.supplierOptions(H.madar).mine.map((s: any) => s.name), [ALNOOR]);
  const mank = H.company("AL MANKHOOL");
  run("UPDATE companies SET active=0 WHERE id=?", mank);
  assert.deepEqual(mr.supplierOptions(H.madar).groups, {});
  run("UPDATE companies SET active=1, is_construction=0 WHERE id=?", mank);
  assert.deepEqual(mr.supplierOptions(H.madar).groups, {});
  run("UPDATE companies SET is_construction=1 WHERE id=?", mank);
  run("UPDATE co_suppliers SET active=0 WHERE company_id=?", mank);
  assert.deepEqual(mr.supplierOptions(H.madar).groups, {});
});

test("supplierIntoCompany: own supplier returned as is; another company's is copied once; same name reused", () => {
  const own = supId(ALNOOR);
  assert.equal(mr.supplierIntoCompany(H.coord(), own), own);
  const mank = H.company("AL MANKHOOL");
  const eth = supId("Emirates Tools & Hardware", mank);
  const before = Number(val("SELECT COUNT(*) FROM co_suppliers WHERE company_id=?", H.madar));
  const copy = mr.supplierIntoCompany(H.coord(), eth);
  assert.notEqual(copy, eth);
  const c = one<any>("SELECT * FROM co_suppliers WHERE id=?", copy);
  const src = one<any>("SELECT * FROM co_suppliers WHERE id=?", eth);
  assert.equal(c.company_id, H.madar);
  for (const k of ["name", "phone", "email", "address", "trn", "contact_person"]) assert.equal(c[k], src[k], k);
  assert.equal(mr.supplierIntoCompany(H.coord(), eth), copy, "second pick reuses the copy");
  assert.equal(Number(val("SELECT COUNT(*) FROM co_suppliers WHERE company_id=?", H.madar)), before + 1);
  // a name that already exists here (Al Noor exists in both) → the local one
  assert.equal(mr.supplierIntoCompany(H.coord(), supId(ALNOOR, mank)), own);
  refuses(() => mr.supplierIntoCompany(H.coord(), 99999), /Supplier not found/);
  assert.ok(all<any>("SELECT * FROM mr_history WHERE action='Supplier copied from another company'").length === 1);
});

test("QUESTION: supplierIntoCompany does not copy the trade licence or categories", () => {
  const mank = H.company("AL MANKHOOL");
  const eth = supId("Emirates Tools & Hardware", mank);
  run("UPDATE co_suppliers SET trade_licence='TL-1', categories='Tools' WHERE id=?", eth);
  const copy = one<any>("SELECT * FROM co_suppliers WHERE id=?", mr.supplierIntoCompany(H.coord(), eth));
  assert.equal(copy.trade_licence, null);
  assert.equal(copy.categories, null);
});

// ---------------------------------------------------------------- createSupplier
test("createSupplier: PO editors only; name required; same name (any case, spaces) returns the existing one", () => {
  for (const c of [H.eng(), H.store(), H.acc()]) refuses(() => mr.createSupplier(c, { name: "X" }), /You cannot add suppliers/);
  refuses(() => mr.createSupplier(H.coord(), { name: "  " }), /Supplier name is required/);
  assert.equal(mr.createSupplier(H.coord(), { name: "  al noor building materials llc " }), supId(ALNOOR));
  const id = mr.createSupplier(H.buyer(), { name: " New Trading ", phone: " 04 1 ", email: "a@b.co", trn: "100" });
  const s = one<any>("SELECT * FROM co_suppliers WHERE id=?", id);
  assert.equal(s.name, "New Trading");
  assert.equal(s.phone, "04 1");
  assert.equal(s.company_id, H.madar);
  assert.equal(s.active, 1);
});

// ---------------------------------------------------------------- saveSupplier
test("saveSupplier: who may change suppliers", () => {
  for (const c of [H.eng(), H.store(), H.acc()]) refuses(() => mr.saveSupplier(c, null, { name: "X" }), /You cannot change suppliers/);
  // Settings access alone is enough
  run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, H.uid("accounts@demo.local"), "settings", null, "2026-01-01");
  assert.ok(mr.saveSupplier(H.acc(), null, { name: "By Settings" }).id);
});

test("saveSupplier: name required, email checked, duplicate names refused (case and spaces ignored)", () => {
  refuses(() => mr.saveSupplier(H.coord(), null, { name: "" }), /Supplier name is required/);
  refuses(() => mr.saveSupplier(H.coord(), null, { name: "A", email: "not-an-email" }), /That email address does not look right/);
  refuses(() => mr.saveSupplier(H.coord(), null, { name: "A", email: "a@b" }), /does not look right/);
  refuses(() => mr.saveSupplier(H.coord(), null, { name: " AL NOOR building materials llc " }), /A supplier called “AL NOOR building materials llc” already exists/);
  refuses(() => mr.saveSupplier(H.coord(), supId("Gulf Steel Trading"), { name: ALNOOR }), /already exists/);
  // the same name in another company is fine
  const mank = H.company("AL MANKHOOL");
  assert.ok(mr.saveSupplier(H.ctx("coordinator@demo.local", mank), null, { name: "Gulf Steel Trading" }).id);
});

test("saveSupplier: add, then edit — each changed field logged with old and new; no change → nothing logged", () => {
  const r = mr.saveSupplier(H.coord(), null, { name: "Dubai Tools Trading", phone: "04 111 2222", trade_licence: "TL-778", categories: "Power tools" });
  assert.equal(r.notice, "Dubai Tools Trading added.");
  const id = r.id!;
  assert.deepEqual(q.history("supplier", id).map((h: any) => h.action), ["Supplier added"]);
  const same = { name: "Dubai Tools Trading", phone: "04 111 2222", trade_licence: "TL-778", categories: "Power tools" };
  assert.equal(mr.saveSupplier(H.coord(), id, same).notice, "Nothing changed.");
  const r2 = mr.saveSupplier(H.coord(), id, { ...same, phone: "04 111 3333", email: "x@y.ae", categories: "" });
  assert.equal(r2.notice, "Supplier saved.");
  const h = q.history("supplier", id).slice(1);
  assert.deepEqual(h.map((x: any) => [x.action, x.field, x.old_value, x.new_value]), [
    ["Phone changed", "phone", "04 111 2222", "04 111 3333"],
    ["Email changed", "email", "", "x@y.ae"],
    ["Items / categories supplied changed", "categories", "Power tools", ""],
  ]);
  const s = one<any>("SELECT * FROM co_suppliers WHERE id=?", id);
  assert.equal(s.phone, "04 111 3333");
  assert.equal(s.categories, "");
  // renaming to its own name in another case is allowed (not a clash with itself)
  mr.saveSupplier(H.coord(), id, { ...same, phone: "04 111 3333", email: "x@y.ae", categories: "", name: "DUBAI TOOLS TRADING" });
  assert.equal(one<any>("SELECT name FROM co_suppliers WHERE id=?", id).name, "DUBAI TOOLS TRADING");
});

test("saveSupplier: a supplier of another company is not found", () => {
  const mank = H.company("AL MANKHOOL");
  refuses(() => mr.saveSupplier(H.coord(), supId("Emirates Tools & Hardware", mank), { name: "Hijack" }), /Supplier not found/);
});

// ---------------------------------------------------------------- setSupplierActive
test("setSupplierActive: permission, company, notice, history", () => {
  const id = supId("Gulf Steel Trading");
  refuses(() => mr.setSupplierActive(H.eng(), id, false), /You cannot change suppliers/);
  refuses(() => mr.setSupplierActive(H.coord(), supId("Emirates Tools & Hardware", H.company("AL MANKHOOL")), false), /Supplier not found/);
  assert.equal(mr.setSupplierActive(H.coord(), id, false).notice, "Gulf Steel Trading is inactive: it is no longer offered on new POs.");
  assert.equal(one<any>("SELECT active FROM co_suppliers WHERE id=?", id).active, 0);
  assert.equal(mr.setSupplierActive(H.coord(), id, true).notice, "Gulf Steel Trading is active again.");
  assert.deepEqual(q.history("supplier", id).map((h: any) => h.action), ["Supplier made inactive", "Supplier made active"]);
});

// ---------------------------------------------------------------- supplierList / supplierDetail
const alnoor = () => supId(ALNOOR);
const hdr = (o: Record<string, unknown> = {}) => ({ site_id: H.site("JVC"), supplier_id: alnoor(), ...o });
function poWith(lines: any[], o: Record<string, unknown> = {}, until: "pending" | "approved" | "received" | "rejected" | "cancelled" | "draft" = "approved") {
  const id = mr.createPo(H.coord(), hdr(o), lines, until === "draft").id!;
  if (until === "rejected") mr.decidePo(H.buyer(), id, false, "no");
  if (until === "cancelled") mr.poTransition(H.coord(), id, "cancelled");
  if (until === "approved" || until === "received") mr.decidePo(H.buyer(), id, true, "");
  if (until === "received") mr.receive(H.store(), id, { location: "Gate" }, q.getPoLines(id).map((l: any) => ({ po_line_id: l.id, qty: l.qty })));
  return id;
}

test("supplierList: a supplier with no POs has 0 POs, 0 spend, no dates; inactive listed last", () => {
  mr.setSupplierActive(H.coord(), alnoor(), false);
  const rows = sup.supplierList(H.madar);
  assert.deepEqual(rows.map((r: any) => r.name), ["Gulf Steel Trading", ALNOOR]);
  const g = rows[0];
  assert.equal(g.pos, 0);
  assert.equal(g.spend, 0);
  assert.equal(g.last_quote, null);
  assert.equal(g.last_delivery, null);
  assert.ok(sup.supplierList(H.company("AL MANKHOOL")).every((r: any) => r.company_id === H.company("AL MANKHOOL")));
});

test("supplierList / supplierDetail: PO count leaves out cancelled; spend counts only decided POs, with VAT", () => {
  poWith([{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }], { vat_rate: 5 }, "approved"); // 50 + 2.5
  poWith([{ description: "Helmets", unit: "pcs", qty: 4, unit_price: 25 }], { vat_rate: 0 }, "received"); // 100
  poWith([{ description: "A", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "pending");
  poWith([{ description: "B", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "rejected");
  poWith([{ description: "C", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "draft");
  poWith([{ description: "D", unit: "pcs", qty: 1, unit_price: 1000 }], {}, "cancelled");
  const row = sup.supplierList(H.madar).find((r: any) => r.id === alnoor());
  assert.equal(row.pos, 5, "cancelled not counted; draft, pending and rejected are");
  assert.ok(Math.abs(row.spend - 152.5) < 1e-9, `spend ${row.spend}`);
  const d = sup.supplierDetail(H.madar, alnoor())!;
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

test("supplierDetail: last quote is the quotation date when given, else the PO date; history covers supplier and its POs", () => {
  const a = poWith([{ description: "Gloves", unit: "pair", qty: 1, unit_price: 5 }], { quotation_ref: "Q-1", quotation_date: "2099-01-31" });
  poWith([{ description: "Gloves", unit: "pair", qty: 1, unit_price: 4 }]);
  const d = sup.supplierDetail(H.madar, alnoor())!;
  assert.equal(d.lastQuote, "2099-01-31");
  assert.equal(sup.supplierList(H.madar).find((r: any) => r.id === alnoor()).last_quote, "2099-01-31");
  const quoted = d.prices.find((p: any) => p.quotation_ref === "Q-1");
  assert.equal(quoted.quote_date, "2099-01-31");
  assert.equal(quoted.po_id, a);
  const unquoted = d.prices.find((p: any) => !p.quotation_ref);
  assert.match(unquoted.quote_date, /^\d{4}-\d{2}-\d{2}$/);
  const cur = one<any>("SELECT * FROM co_suppliers WHERE id=?", alnoor());
  mr.saveSupplier(H.coord(), alnoor(), { ...cur, phone: "1" });
  const acts = d.history.map((h: any) => h.action);
  assert.ok(acts.includes("PO raised") && acts.includes("Purchase approved"));
  const acts2 = sup.supplierDetail(H.madar, alnoor())!.history.map((h: any) => `${h.entity}:${h.action}`);
  assert.equal(acts2[0], "supplier:Phone changed", "newest first");
});

test("supplierDetail: null for a supplier of another company or unknown id", () => {
  assert.equal(sup.supplierDetail(H.madar, supId("Emirates Tools & Hardware", H.company("AL MANKHOOL"))), null);
  assert.equal(sup.supplierDetail(H.madar, 99999), null);
});

test("supplier spend with decimals: list and detail agree", () => {
  poWith([{ description: "Bolts", unit: "box", qty: 3, unit_price: 0.1 }, { description: "Nuts", unit: "box", qty: 7, unit_price: 1.15 }], { vat_rate: 5 });
  const row = sup.supplierList(H.madar).find((r: any) => r.id === alnoor());
  const d = sup.supplierDetail(H.madar, alnoor())!;
  const expected = (0.3 + 8.05) * 1.05; // 8.7675
  assert.ok(Math.abs(row.spend - expected) < 1e-9);
  assert.ok(Math.abs(d.spend - expected) < 1e-9);
});
