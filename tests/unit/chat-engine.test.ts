// The built-in chat helper's reading of words: numbers, dates and times, quantities, item names.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../../lib/chat-engine";

const NOW = "2026-12-26 10:00:00"; // a Saturday

test("numberWords: spoken numbers become digits", () => {
  assert.equal(E.numberWords("twenty five bags"), "25 bags");
  assert.equal(E.numberWords("two hundred and fifty blocks"), "250 blocks");
  assert.equal(E.numberWords("a hundred nails"), "100 nails");
  assert.equal(E.numberWords("one thousand two hundred"), "1200");
  assert.equal(E.numberWords("a dozen gloves"), "a 12 gloves");
});

test("norm: sizes split from numbers, inch marks spelled out, thousands joined", () => {
  assert.equal(E.norm("Steel 8mm"), "steel 8 mm");
  assert.equal(E.norm('4"solid blocks'), "4 inch solid blocks");
  assert.equal(E.norm("1,200 Blocks"), "1200 blocks");
  assert.equal(E.norm("2o cement"), "20 cement");
  assert.equal(E.norm("1oo bags"), "100 bags");
});

test("takeWhen: days and times in site words", () => {
  const w = (t: string) => { const x = E.takeWhen(E.norm(t), NOW); return [x.date, x.time]; };
  assert.deepEqual(w("tomorrow morning"), ["2026-12-27", "08:00"]);
  assert.deepEqual(w("tommorow 8am"), ["2026-12-27", "08:00"]);
  assert.deepEqual(w("day after tomorrow at 3 pm"), ["2026-12-28", "15:00"]);
  assert.deepEqual(w("monday afternoon"), ["2026-12-28", "14:00"]);
  assert.deepEqual(w("next saturday"), ["2027-01-02", null]);
  assert.deepEqual(w("27 dec 10:30"), ["2026-12-27", "10:30"]);
  assert.deepEqual(w("jan 5"), ["2027-01-05", null]);
  assert.deepEqual(w("5/1 at 9"), ["2027-01-05", "09:00"]);
  assert.deepEqual(w("2027-02-03 7:15 am"), ["2027-02-03", "07:15"]);
  assert.deepEqual(w("asap"), ["2026-12-26", "12:00"]);
  assert.deepEqual(w("by 4 pm"), ["2026-12-26", "16:00"]); // later today
  assert.deepEqual(w("9 am"), ["2026-12-27", "09:00"]); // already past: tomorrow
  assert.deepEqual(w("20 bags cement"), [null, null]);
  assert.deepEqual(w("time 11"), ["2026-12-26", "11:00"]);
  assert.deepEqual(w("time is 2 pm"), ["2026-12-26", "14:00"]);
  assert.deepEqual(w("tomorrow time 9:30"), ["2026-12-27", "09:30"]);
  assert.deepEqual(w("this morning"), ["2026-12-26", "08:00"]); // today, even if gone: the chat asks again
  assert.deepEqual(w("today evening"), ["2026-12-26", "17:00"]);
  assert.equal(E.takeWhen(E.norm("20 bags cement tomorrow"), NOW).rest, "20 bags cement");
});

test("takeExpiry: a month and year is the last day of that month", () => {
  assert.equal(E.takeExpiry(E.norm("expiry march 2027")), "2027-03-31");
  assert.equal(E.takeExpiry(E.norm("exp 02/2028")), "2028-02-29");
});

test("qtyUnit: the counting number wins over sizes and bag weights", () => {
  assert.deepEqual(E.qtyUnit(E.norm("20 bags of cement")), { qty: 20, unit: "bag" });
  assert.deepEqual(E.qtyUnit(E.norm("8mm steel 100 pieces")), { qty: 100, unit: "pcs" });
  assert.deepEqual(E.qtyUnit(E.norm("50kg cement 2 bags")), { qty: 2, unit: "bag" });
  assert.deepEqual(E.qtyUnit(E.norm("3 rolls of mesh")), { qty: 3, unit: "roll" });
  assert.deepEqual(E.qtyUnit(E.norm("a wheel barrow")), { qty: 1, unit: null });
  assert.deepEqual(E.qtyUnit(E.norm("cement")), { qty: null, unit: null });
});

test("matchName: voice slips and plurals; a choice when it is not clear", () => {
  const list = ["Cement", "White Cement", "Solid blocks", "Hollow blocks", "Safety helmet", "Steel 8mm", "Steel 12m", "Wheel barrow"].map((name) => ({ name }));
  const m = (t: string) => { const r = E.matchName(E.norm(t).split(" "), list); return r.best?.name ?? r.ties.map((x) => x.name).sort(); };
  assert.equal(m("semen"), "Cement");
  assert.equal(m("white cement"), "White Cement");
  assert.equal(m("helmets"), "Safety helmet");
  assert.equal(m("steel 8mm"), "Steel 8mm");
  assert.equal(m("wheel barrows"), "Wheel barrow");
  assert.deepEqual(m("blocks"), ["Hollow blocks", "Solid blocks"]);
  assert.equal(m("100 steel 8mm"), "Steel 8mm");
  assert.equal(m("make cement 30"), "Cement");
  assert.deepEqual(m("steel"), ["Steel 12m", "Steel 8mm"]);
  assert.deepEqual(m("diesel"), []);
});

test("pickIndex and pieces", () => {
  assert.equal(E.pickIndex("2", 3), 1);
  assert.equal(E.pickIndex("the first one", 3), 0);
  assert.equal(E.pickIndex("last", 3), 2);
  assert.equal(E.pickIndex("7", 3), null);
  assert.deepEqual(E.pieces("20 bags cement, 5 helmets and 2 rolls mesh. 2.5 kg nails"), ["20 bags cement", "5 helmets", "2 rolls mesh", "2.5 kg nails"]);
});

test("receiveTurn: the place can be corrected at the read-back in many ways", () => {
  const data: any = { pos: [{ id: 6, number: "LPO-2026-0006", supplier: "Test", site_id: 1, store: "JVC Store", delivery_date: null, zones: [],
    lines: [{ id: 1, description: 'Refill paint roller 4"', unit: "pcs", rest: 490, has_expiry: false }] }] };
  const ready = (location: string): any => ({ po_id: 6, location, dn_ref: null, ask: "ready",
    lines: [{ po_line_id: 1, qty: 400, rejected: null, reject_reason: null, batch_date: null, expiry_date: null }] });
  const place = (said: string) => E.receiveTurn(data, ready("Kbc"), said).draft.location;
  assert.equal(place("note KBC placed at JVC"), "Jvc");
  assert.equal(place("change location to JVC store"), "Jvc Store");
  assert.equal(place("location main store"), "Main Store");
  assert.equal(place("move it to bay 3"), "Bay 3");
  assert.equal(place("not KBC, at JVC site"), "Jvc Site");
  assert.equal(place("no its main store"), "Main Store");
  assert.equal(place("the place is container 2"), "Container 2");
  // A plain "no" asks what to change and keeps everything.
  const no = E.receiveTurn(data, ready("Kbc"), "no");
  assert.equal(no.draft.location, "Kbc");
  assert.match(no.reply, /What should I change/);
  // Nonsense at the read-back says what can be changed, and keeps the read-back.
  const huh = E.receiveTurn(data, ready("Kbc"), "blah blah");
  assert.equal(huh.draft.ask, "ready");
  assert.match(huh.reply, /^Sorry, I did not get that\. Say yes to save it/);
  // Quantity and delivery note still work at the read-back.
  assert.equal(E.receiveTurn(data, ready("Kbc"), "450 pcs").draft.lines[0].qty, 450);
  const dn = E.receiveTurn(data, ready("Kbc"), "delivery note 5521");
  assert.equal(dn.draft.dn_ref, "5521");
  assert.match(dn.reply, /Delivery note 5521 noted/);
});

test("requestTurn: a change while it asks which item to remove changes it, never removes it", () => {
  const rd: any = { sites: [{ id: 1, name: "JVC School Site", code: "JVC", store: "JVC store", zones: [] }, { id: 2, name: "Villa", code: "VIL", store: "Villa store", zones: [] }],
    items: ["Cement", "Safety helmet", "Wheel barrow"].map((name, i) => ({ id: i + 1, name, unit: ["bags", "pcs", "pcs"][i], tool: false, free: { 1: 50 } })) };
  let d: any = { site_id: null, lines: [], when_date: null, when_time: null, notes: null, ask: null };
  for (const m of ["cement 20", "add 3 wheel barrows"]) d = E.requestTurn(rd, d, m).draft;
  const r1 = E.requestTurn(rd, d, "remove helmet");
  assert.match(r1.reply, /Helmet is not on this request/);
  assert.equal(r1.draft.lines.length, 2);
  const r2 = E.requestTurn(rd, r1.draft, "change cement to 25");
  assert.deepEqual(r2.draft.lines.map((l: any) => [l.description, l.qty]), [["Cement", 25], ["Wheel barrow", 3]]);
  assert.equal(E.requestTurn(rd, r1.draft, "2").draft.lines.length, 1); // a number still answers it
});
