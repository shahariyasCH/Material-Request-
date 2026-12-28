import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { all, run, val } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { adviceFor, adviceLines, itemQuotes, recommend } from "../../lib/price-advice";
import { poFormData } from "../../lib/poform";
import { money } from "../../lib/shared";
import { daysFromToday } from "../../lib/time";

let H: Awaited<ReturnType<typeof helpers>>;
let alnoor = 0, gulf = 0;
beforeEach(async () => {
  await freshDb(); H = await helpers();
  alnoor = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));
  gulf = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", H.madar));
});

/** An earlier LPO for the JVC store, bought directly. */
async function lpo(supplier: number, lines: { description: string; unit: string; unit_price: number; item_id?: number }[], draft = false) {
  const id = (await mr.createPo(await H.coord(), { site_id: H.jvc, supplier_id: supplier, delivery_date: daysFromToday(5) },
    lines.map((l) => ({ ...l, qty: 10 })), draft)).id!;
  return id;
}
/** Submitted at JVC, not in stock, approved by Test: Ready to buy. Returns the approval result and the line. */
async function readyToBuy(description = "Bitumen primer", unit = "pail") {
  const rid = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description, unit, qty: 20, est_price: 0 }])).id!;
  await mr.submitRequest(await H.eng(), rid);
  const lid = (await q.getLines(rid))[0].id;
  await mr.stockCheck(await H.store(), lid, { result: "buy" });
  const res = await mr.approve(await H.test(), rid, [{ line_id: lid, action: "approve" }]);
  return { rid, lid, res };
}

test("the latest price of each supplier counts; drafts and rejected LPOs do not; cheapest first", async () => {
  const BIT = { description: "Bitumen primer", unit: "pail" };
  await lpo(alnoor, [{ ...BIT, unit_price: 30 }]);
  await lpo(gulf, [{ ...BIT, unit_price: 25 }]);
  await run("UPDATE mr_pos SET created_at='2026-01-01 08:00:00' WHERE company_id=?", H.madar); // the two above are older
  await lpo(alnoor, [{ ...BIT, unit_price: 22 }]); // Al Noor's newer price
  await lpo(gulf, [{ ...BIT, unit_price: 1 }], true); // a draft: not a price
  const rej = await lpo(gulf, [{ ...BIT, unit_price: 2 }]);
  await mr.decidePo(await H.buyer(), rej, false, "Too dear");
  await lpo(gulf, [{ description: "Bitumen primer", unit: "drum", unit_price: 5 }]); // another unit: another item
  const a = (await adviceFor(H.madar, [{ key: "x", description: " bitumen  PRIMER", unit: "pail" }])).x;
  assert.deepEqual(a.quotes.map((x) => [x.supplier_name, x.unit_price]), [["Al Noor Building Materials LLC", 22], ["Gulf Steel Trading", 25]]);
  assert.match(adviceLines([{ key: "x", description: "Bitumen primer" }], { x: a }, money)[0], /Al Noor Building Materials LLC AED 22\.00 .*next Gulf Steel Trading AED 25\.00/);
});

test("Ready to buy: the agent writes the cheapest supplier on the request and in the raise-LPO email", async () => {
  await lpo(gulf, [{ description: "Bitumen primer", unit: "pail", unit_price: 24 }]);
  await lpo(alnoor, [{ description: "Bitumen primer", unit: "pail", unit_price: 27 }]);
  const before = Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
  const { rid, res } = await readyToBuy();
  assert.match(res.notice || "", /Madhralwadhi suggests Gulf Steel Trading \(cheapest for 1 of 1/);
  const h = (await q.history("request", rid)).find((x: any) => /^Supplier advice/.test(x.action));
  assert.equal(h.action, "Supplier advice: Gulf Steel Trading");
  assert.match(h.note, /Gulf Steel Trading AED 24\.00/);
  assert.equal(h.user_name, "Madhralwadhi (LPO)");
  const mail = (await all<any>("SELECT * FROM mr_mail_log WHERE id>? AND subject LIKE 'Approved to buy%'", before))[0];
  assert.ok(mail, "raise-LPO email sent");
  assert.match(mail.html, /Madhralwadhi checked supplier prices/);
  assert.match(mail.html, /Recommended supplier: <b>Gulf Steel Trading<\/b>/);
});

test("no earlier price: says so, and names who sold that kind of item", async () => {
  const cement = await H.item("Cement OPC 50kg");
  await lpo(gulf, [{ description: "Cement OPC 50kg", unit: "bag", unit_price: 15, item_id: cement }]);
  const white = (await mr.createItem(await H.store(), { name: "White cement", unit: "bag", category: "Cement" })).id!;
  const a = (await adviceFor(H.madar, [{ key: "w", item_id: white, description: "White cement", unit: "bag" }])).w;
  assert.deepEqual(a.quotes, []);
  assert.equal(a.category, "Cement");
  assert.deepEqual(a.sameKind!.map((x) => x.supplier_name), ["Gulf Steel Trading"]);
  const { rid } = await readyToBuy("Glass wool", "roll");
  assert.ok((await q.history("request", rid)).some((x: any) => x.action === "Supplier advice: no earlier prices"));
  assert.deepEqual((await itemQuotes(H.madar))[cement].map((x) => x.unit_price), [15]);
});

test("the pick: cheapest on most lines, then more lines priced, then the lower total", () => {
  const Q = (id: number, p: number) => ({ supplier_id: id, supplier_name: `S${id}`, unit_price: p, po_id: 1, po_number: "LPO", date: "2026-01-01" });
  assert.equal(recommend([{ quotes: [] }]), null);
  assert.equal(recommend([{ quotes: [Q(1, 5), Q(2, 6)] }, { quotes: [Q(1, 9), Q(2, 10)] }])!.supplier_id, 1);
  assert.equal(recommend([{ quotes: [Q(1, 5), Q(2, 6)] }, { quotes: [Q(2, 3)] }, { quotes: [Q(2, 4), Q(1, 7)] }])!.supplier_id, 2, "cheapest on 2 of 3");
  const tie = recommend([{ quotes: [Q(1, 5)] }, { quotes: [Q(2, 5), Q(1, 50)] }], [1, 1])!;
  assert.equal(tie.supplier_id, 1, "both cheapest once: S1 has a price for both lines");
  assert.deepEqual([tie.cheapest, tie.priced, tie.of], [1, 2, 2]);
});

test("the LPO form gets the advice for each line waiting to be bought", async () => {
  await lpo(alnoor, [{ description: "Bitumen primer", unit: "pail", unit_price: 21 }]);
  const { lid } = await readyToBuy();
  const d = await poFormData(H.madar, H.jvc);
  assert.equal(d.advice[String(lid)].quotes[0].supplier_name, "Al Noor Building Materials LLC");
  assert.equal(d.advice[String(lid)].quotes[0].unit_price, 21);
});
