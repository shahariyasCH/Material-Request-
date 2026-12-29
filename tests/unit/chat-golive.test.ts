// The chat never sends, saves or writes down something other than what the person said: sister items stay apart,
// "yes, but …" is a change, units are never swapped, item names are not dates, and nothing lands on another line.
import { freshDb, helpers } from "./_setup";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import * as A from "../../lib/assistant";
import * as E from "../../lib/chat-engine";
import { lpoTurn, type LpoData, type LpoDraft } from "../../lib/chat-lpo";
import { geminiRewrite } from "../../lib/gemini";

before(async () => { await freshDb(); await helpers(); });

const ITEMS: [string, string][] = [["Cement OPC 50kg", "bag"], ["White cement 40kg", "bag"], ["Steel bar 8mm", "pcs"], ["Steel bar 12mm", "pcs"], ["Hollow blocks 8 inch", "pcs"],
  ["Solid blocks 8 inch", "pcs"], ["PVC pipe 20mm", "length"], ["PVC pipe 25mm", "length"], ["Nails", "box"], ["Bitumen primer", "pail"], ["Wheel barrow", "pcs"], ["Sand", "m³"], ["Plywood 18mm", "sheet"]];
const dataOf = (items: [string, string][]): A.RequestData => ({
  sites: [{ id: 1, name: "JVC School Project", code: "JVC", store: "JVC Store", zones: [] }, { id: 2, name: "Villa", code: "VIL", store: "Villa Store", zones: [] }],
  items: items.map(([name, unit], i) => ({ id: i + 1, name, unit, tool: false, free: {} })),
});
const FULL = dataOf(ITEMS);
/** A shorter list: one cement, one steel bar, one kind of block. */
const FEW = dataOf([["Cement OPC 50kg", "bag"], ["Steel bar 8mm", "pcs"], ["Hollow blocks", "pcs"], ["PVC pipe 20mm", "length"], ["Nails", "box"]]);
const W = " for jvc tomorrow 8 am";

type Out = Extract<A.TurnOut, { ok: true }>;
/** The whole conversation through chatTurn, with the draft cleaned each time as the phone does. */
async function chat(mode: A.Mode, data: A.AnyData, msgs: string[], start?: A.Draft): Promise<Out> {
  let draft: A.Draft = start || A.emptyDraft(mode), out: Out | null = null;
  for (const text of msgs) {
    const o = await A.chatTurn(mode, data, [{ role: "user", text }], A.cleanDraft(mode, data, draft));
    assert.ok(o.ok);
    out = o as Out; draft = out.draft;
  }
  return out!;
}
const lines = (o: Out) => (o.draft as A.RequestDraft).lines.map((l) => [l.qty, l.unit, l.description]);
const ask = (data: A.RequestData, ...msgs: string[]) => chat("request", data, msgs);

// ---------------------------------------------------------------- agents0: sister items
test("two sizes or kinds in one message are two lines", async () => {
  assert.deepEqual(lines(await ask(FULL, "50 pieces Steel bar 8mm, 30 pieces Steel bar 12mm" + W)), [[50, "pcs", "Steel bar 8mm"], [30, "pcs", "Steel bar 12mm"]]);
  assert.deepEqual(lines(await ask(FULL, "20 bags OPC cement and 5 bags white cement" + W)), [[20, "bag", "Cement OPC 50kg"], [5, "bag", "White cement 40kg"]]);
  assert.deepEqual(lines(await ask(FULL, "100 hollow blocks and 50 solid blocks" + W)), [[100, "pcs", "Hollow blocks 8 inch"], [50, "pcs", "Solid blocks 8 inch"]]);
  assert.deepEqual(lines(await ask(FULL, "5 PVC pipe 20mm, 7 PVC pipe 25mm" + W)), [[5, "length", "PVC pipe 20mm"], [7, "length", "PVC pipe 25mm"]]);
  assert.deepEqual(lines(await ask(FULL, "50 pcs steel bar 8mm and 30 of 12mm" + W)), [[50, "pcs", "Steel bar 8mm"], [30, "pcs", "Steel bar 12mm"]]);
});

test("the second one in a later message is added too, also when it is not on the item list", async () => {
  assert.deepEqual(lines(await ask(FULL, "100 hollow blocks" + W, "50 solid blocks")), [[100, "pcs", "Hollow blocks 8 inch"], [50, "pcs", "Solid blocks 8 inch"]]);
  assert.deepEqual(lines(await ask(FEW, "20 bags OPC cement, 5 bags white cement" + W)), [[20, "bag", "Cement OPC 50kg"], [5, "bag", "White Cement"]]);
  assert.deepEqual(lines(await ask(FEW, "50 steel bar 8mm" + W, "30 steel bar 12mm")), [[50, "pcs", "Steel bar 8mm"], [30, "pcs", "Steel Bar 12mm"]]);
  assert.deepEqual(lines(await ask(FEW, "100 hollow blocks, 50 solid blocks" + W)), [[100, "pcs", "Hollow blocks"], [50, "pcs", "Solid Blocks"]]);
  assert.deepEqual(lines(await ask(FEW, "5 pvc pipe 20mm and 5 pvc pipe 25mm" + W)), [[5, "length", "PVC pipe 20mm"], [5, "pcs", "Pvc Pipe 25mm"]]);
});

test("something that only looks like a listed item is asked about, never taken for it", async () => {
  const o = await ask(FEW, "5 bags white cement" + W);
  assert.match(o.reply, /Which one do you mean\?\n1\. Cement OPC 50kg\n2\. White Cement \(not on the item list\)/);
  assert.deepEqual(o.quick?.map((q) => q.label), ["Cement OPC 50kg", "White Cement"]);
  assert.equal(o.ready, false);
  const picked = await chat("request", FEW, ["2"], o.draft);
  assert.deepEqual(lines(picked), [[5, "bag", "White Cement"]]);
  assert.equal(picked.ready, true);
  assert.deepEqual(lines(await ask(FEW, "10 steel bar 16mm" + W, "16mm")), [[10, "pcs", "Steel Bar 16mm"]]);
});

test("several unclear items are asked one after the other and none is lost", async () => {
  const a = await ask(FULL, "10 pvc pipe, 20 cement, 3 boxes nails" + W);
  assert.match(a.reply, /1\. PVC pipe 20mm\n2\. PVC pipe 25mm/);
  const b = await chat("request", FULL, ["25mm"], a.draft);
  assert.match(b.reply, /1\. Cement OPC 50kg\n2\. White cement 40kg/);
  const c = await chat("request", FULL, ["the second one"], b.draft);
  assert.deepEqual(lines(c), [[3, "box", "Nails"], [10, "length", "PVC pipe 25mm"], [20, "bag", "White cement 40kg"]]);
  assert.equal(c.ready, true);
  // Another item said instead of an answer is added, and the question comes again.
  const d = await chat("request", FULL, ["5 wheel barrows"], b.draft);
  assert.ok(lines(d).some((l) => l[2] === "Wheel barrow" && l[0] === 5));
  assert.match(d.reply, /Which one do you mean/);
});

test("changes still change the line", async () => {
  assert.deepEqual(lines(await ask(FEW, "20 bags cement" + W, "change cement to 30")), [[30, "bag", "Cement OPC 50kg"]]);
  assert.deepEqual(lines(await ask(FEW, "20 bags cement" + W, "make cement 30")), [[30, "bag", "Cement OPC 50kg"]]);
  assert.deepEqual(lines(await ask(FEW, "20 bags cement" + W, "20 is too much, make it 10")), [[10, "bag", "Cement OPC 50kg"]]);
  assert.deepEqual(lines(await ask(FULL, "50 steel bar 8mm, 30 steel bar 12mm" + W, "make steel bar 12mm 40")), [[50, "pcs", "Steel bar 8mm"], [40, "pcs", "Steel bar 12mm"]]);
  assert.deepEqual(lines(await ask(FULL, "100 hollow blocks" + W, "change hollow blocks to solid blocks")), [[100, "pcs", "Solid blocks 8 inch"]]);
  assert.match((await ask(FULL, "20 opc cement, 5 white cement" + W, "change cement to 30")).reply, /Which one do you mean/); // two cements: asked
});

test("voice typing without commas, and a removal with something else after it", async () => {
  assert.deepEqual(lines(await ask(FULL, "20 bags opc cement 5 wheel barrows 2 boxes nails" + W)), [[20, "bag", "Cement OPC 50kg"], [5, "pcs", "Wheel barrow"], [2, "box", "Nails"]]);
  assert.deepEqual(lines(await ask(FEW, "20 cement, 100 hollow blocks" + W, "remove cement and add 5 boxes nails")), [[100, "pcs", "Hollow blocks"], [5, "box", "Nails"]]);
  assert.deepEqual(lines(await ask(FEW, "20 cement, 100 hollow blocks" + W, "remove the last one")), [[20, "bag", "Cement OPC 50kg"]]);
  const o = await ask(FEW, "20 cement, 100 hollow blocks" + W, "remove white cement");
  assert.match(o.reply, /White Cement is not on this request/);
  assert.equal(lines(o).length, 2);
});

// ---------------------------------------------------------------- agents1: only a plain yes sends
test("saysYes: a yes and nothing else", () => {
  for (const t of ["yes", "ok", "Yes!", "yes please", "ok send it", "yes send", "confirm", "correct", "Yes, send it.", "go ahead", "ok good sir", "that is right"]) assert.equal(E.saysYes(t), true, t);
  for (const t of ["ok remove cement", "yes but change the site to Villa", "send it to Villa", "good but for tomorrow evening", "yes and 5 helmets", "ok 30", "send tomorrow", "right now", "ok not now", "thats all", "no", ""]) assert.equal(E.saysYes(t), false, t);
});

test("at the read-back, 'yes but …' is a change that is read back again; a plain yes sends", async () => {
  const start = (await ask(FEW, "20 bags cement, 100 hollow blocks" + W)).draft;
  const say = (t: string) => chat("request", FEW, [t], start);
  const d = (o: Out) => o.draft as A.RequestDraft;
  for (const t of ["yes", "ok", "yes please", "ok send it", "yes send", "confirm", "correct"]) assert.equal(d(await say(t)).ask, "send", t);
  let o = await say("ok remove cement");
  assert.deepEqual(lines(o), [[100, "pcs", "Hollow blocks"]]);
  assert.equal(d(o).ask, "ready");
  o = await say("yes but change the site to Villa");
  assert.equal(d(o).site_id, 2); assert.equal(d(o).ask, "ready"); assert.match(o.reply, /Site: Villa/);
  o = await say("send it to Villa");
  assert.equal(d(o).site_id, 2); assert.equal(d(o).ask, "ready");
  o = await say("good but for tomorrow evening");
  assert.equal(d(o).when_time, "17:00"); assert.equal(d(o).ask, "ready"); assert.match(o.reply, /5 pm/);
  o = await say("ok but not today sir"); // not a yes, whatever it means
  assert.notEqual(d(o).ask, "send");
});

// ---------------------------------------------------------------- agents2: units
test("a unit the store does not use is asked about; reply, draft and card agree", async () => {
  const o = await ask(FULL, "20 kg nails" + W);
  assert.match(o.reply, /The store keeps Nails in boxes, not kg\.\nHow many boxes of Nails\?/);
  assert.deepEqual(lines(o), [[null, "box", "Nails"]]);
  assert.equal(o.ready, false);
  const p = await chat("request", FULL, ["3"], o.draft);
  assert.match(p.reply, /1\. 3 boxes of Nails/);
  assert.deepEqual(lines(p), [[3, "box", "Nails"]]);
  assert.ok(p.rows.some((r) => r.value === "3 box Nails"));
  // A change of unit at the read-back is asked too.
  const q = await chat("request", FULL, ["make nails 5 kg"], p.draft);
  assert.deepEqual(lines(q), [[null, "box", "Nails"]]);
  assert.equal(q.ready, false);
  // The same item kept in two units: the unit said is the one saved.
  const two = dataOf([["Binding wire", "roll"], ["Binding wire", "kg"]]);
  const r = await ask(two, "15 kg binding wire" + W);
  assert.deepEqual(lines(r), [[15, "kg", "Binding wire"]]);
  assert.match(r.reply, /15 kg of Binding wire/);
});

test("the size in a name is not a quantity or a unit", async () => {
  assert.deepEqual(lines(await ask(FEW, "Cement OPC 50kg 20" + W)), [[20, "bag", "Cement OPC 50kg"]]);
  assert.deepEqual(lines(await ask(FEW, "20 cement opc 50kg" + W)), [[20, "bag", "Cement OPC 50kg"]]);
  assert.deepEqual(lines(await ask(FEW, "cement 50kg" + W)), [[null, "bag", "Cement OPC 50kg"]]);
});

test("bucket, yard and wheelbarrow: an item kept in pails still works when someone says bucket", async () => {
  let o = await ask(FULL, "3 buckets of primer" + W);
  assert.deepEqual(lines(o), [[3, "pail", "Bitumen primer"]]);
  assert.match(o.reply, /3 pails of Bitumen primer/);
  o = await ask(dataOf([["Wall paint", "bucket"]]), "4 pails wall paint" + W);
  assert.deepEqual(lines(o), [[4, "bucket", "Wall paint"]]);
  o = await ask(dataOf([["Sand", "wheelbarrow"], ["Wheel barrow", "pcs"]]), "3 wheelbarrows of sand and 2 wheelbarrows" + W);
  assert.deepEqual(lines(o), [[3, "wheelbarrow", "Sand"], [2, "pcs", "Wheel barrow"]]);
  assert.deepEqual(lines(await ask(FULL, "2 wheelbarrows" + W)), [[2, "pcs", "Wheel barrow"]]);
  assert.deepEqual(lines(await ask(FULL, "10 yards of gypsum powder" + W)), [[10, "yard", "Gypsum Powder"]]);
});

test("stock chat: kilos are not saved as bags, and an amount taken off stays an amount taken off", async () => {
  const data: A.StockData = { stores: [{ id: 1, name: "JVC", store: "JVC Store", canChange: true }], items: [{ id: 1, name: "Cement OPC 50kg", unit: "bag", tool: false, reorder: 0, bal: { 1: 120 } }] };
  let o = await chat("stock", data, ["I counted 40 kg cement"]);
  assert.match(o.reply, /keeps Cement OPC 50kg in bags, not kg\. How many bags\?/);
  assert.equal(o.ready, false);
  o = await chat("stock", data, ["38"], o.draft);
  assert.equal((o.draft as A.StockDraft).qty, 38);
  assert.equal(((await chat("stock", data, ["used 5 cement opc 50kg"])).draft as A.StockDraft).qty, -5);
  assert.equal(((await chat("stock", data, ["broke some cement", "4"])).draft as A.StockDraft).qty, -4);
});

// ---------------------------------------------------------------- agents3: names that begin like a month
test("junction, marble, marine, apron and decking are items, not dates", async () => {
  const NOW = "2026-12-26 10:00:00";
  for (const t of ["10 junction boxes", "5 marble tiles", "marble 25", "3 marine plywood", "2 aprons", "20 decking boards", "4 augers", "2 septic tanks", "6 markers", "10 decorative tiles"]) {
    const w = E.takeWhen(E.norm(t), NOW);
    assert.deepEqual([w.date, w.rest], [null, E.norm(t)], t);
  }
  for (const [t, d] of [["28 december", "2026-12-28"], ["5 jan", "2027-01-05"], ["march 3", "2027-03-03"], ["2nd of sept", "2027-09-02"]]) assert.equal(E.takeWhen(E.norm(t), NOW).date, d, t);
  assert.equal(E.takeWhen(E.norm("10 pcs pipe 3/4 inch"), NOW).date, null); // a pipe size
  const o = await ask(FULL, "20 bags cement opc, 10 junction boxes, 5 marble tiles and 2 aprons" + W);
  assert.deepEqual(lines(o), [[20, "bag", "Cement OPC 50kg"], [10, "pcs", "Junction Boxes"], [5, "pcs", "Marble Tiles"], [2, "pcs", "Aprons"]]);
  assert.equal(o.ready, true);
  assert.match((await ask(FULL, "10 junction boxes")).reply, /Added 10 pieces of Junction Boxes/);
});

// ---------------------------------------------------------------- agents4: receiving
const po = (...ls: [string, string, number][]): A.ReceiveData => ({ pos: [{ id: 6, number: "LPO-2026-0006", supplier: "Al Noor Building Materials LLC", site_id: 1, store: "JVC Store", delivery_date: null, zones: [],
  lines: ls.map(([description, unit, rest], i) => ({ id: i + 1, description, unit, rest, has_expiry: false })) }] });
const got = (o: Out) => Object.fromEntries((o.draft as A.ReceiveDraft).lines.filter((l) => l.qty !== null || l.rejected).map((l) => [l.po_line_id, l.rejected ? [l.qty, l.rejected] : l.qty]));
const MIX = po(["Cement OPC 50kg", "bag", 50], ["Hollow blocks", "pcs", 200]);

test("receiving: an item that is not on the LPO is said, never written on another line", async () => {
  let o = await chat("receive", MIX, ["50 cement, 200 blocks, 5 helmets, placed at main store"]);
  assert.deepEqual(got(o), { 1: 50, 2: 200 });
  assert.match(o.reply, /I did not count "Helmets": not on this LPO/);
  o = await chat("receive", MIX, ["5 white cement"]);
  assert.deepEqual(got(o), {});
  assert.match(o.reply, /"White Cement": not on this LPO/);
  assert.equal(o.ready, false);
  o = await chat("receive", po(["Cement OPC 50kg", "bag", 50]), ["5 helmets"]); // the only line stays empty
  assert.deepEqual(got(o), {});
  assert.deepEqual(got(await chat("receive", po(["Cement OPC 50kg", "bag", 50]), ["45 pieces of plywood", "30 bags, 2 wet"])), { 1: [28, 2] });
});

test("receiving: the same item on two LPO lines is filled in order; different ones are asked about", async () => {
  const two = po(["Cement OPC 50kg", "bag", 60], ["Cement OPC 50kg", "bag", 40], ["Hollow blocks", "pcs", 200]);
  assert.deepEqual(got(await chat("receive", two, ["200 blocks, 100 bags cement"])), { 1: 60, 2: 40, 3: 200 });
  assert.deepEqual(got(await chat("receive", two, ["70 bags cement"])), { 1: 60, 2: 10 });
  const over = await chat("receive", two, ["120 bags cement"]);
  assert.match(over.reply, /Only 100 bag Cement OPC 50kg is still to come/);
  const kinds = po(["Hollow blocks", "pcs", 100], ["Solid blocks", "pcs", 100]);
  const o = await chat("receive", kinds, ["80 blocks, placed at main store"]);
  assert.match(o.reply, /Which one is it: .*Hollow blocks/);
  assert.equal(o.ready, false);
  assert.deepEqual(got(await chat("receive", kinds, ["solid"], o.draft)), { 2: 80 });
});

test("receiving: other units are asked about, buckets are pails, and rejects are counted as said", async () => {
  const kg = await chat("receive", MIX, ["40 kg cement"]);
  assert.deepEqual(got(kg), {});
  assert.match(kg.reply, /counts Cement OPC 50kg in bags, not kg/);
  assert.deepEqual(got(await chat("receive", MIX, ["45"], kg.draft)), { 1: 45 });
  assert.deepEqual(got(await chat("receive", po(["Bitumen primer", "pail", 10]), ["10 buckets came"])), { 1: 10 });
  assert.deepEqual(got(await chat("receive", MIX, ["50 bags cement came but 2 torn"])), { 1: [48, 2] });
  assert.deepEqual(got(await chat("receive", MIX, ["50 bags cement 2 wet"])), { 1: [48, 2] });
  assert.deepEqual(got(await chat("receive", MIX, ["everything came but 2 cement wet"])), { 1: [48, 2], 2: 200 });
  const o = await chat("receive", MIX, ["50 bags cement", "main store bay 2"]);
  assert.equal((o.draft as A.ReceiveDraft).location, "Main Store Bay 2");
  assert.equal((await chat("receive", MIX, ["ok but 40 cement"], o.draft)).draft.ask, "ready"); // a change, not a yes
  assert.equal((await chat("receive", MIX, ["ok save it"], o.draft)).draft.ask, "send");
});

// ---------------------------------------------------------------- agents5: the LPO chat
const LPO: LpoData = { vat: 5, suppliers: [{ id: 1, name: "Al Noor Building Materials LLC" }, { id: 2, name: "Gulf Steel Trading" }],
  requests: [{ id: 1, number: "MRF-JVC-2026-0011", site_id: 1, site: "JVC School Project", code: "JVC", store: "JVC Store", lines: ([["Cement OPC 50kg", "bag", 100], ["Hollow blocks", "pcs", 200], ["Steel bar 12mm", "pcs", 30]] as const)
    .map(([description, unit, qty], i) => ({ id: i + 1, description, unit, qty, last_price: null, last_supplier: null })) }] };
const lpo = (msgs: string[]) => {
  let o = { reply: "", draft: A.emptyDraft("lpo") as LpoDraft };
  for (const m of msgs) { o = lpoTurn(LPO, o.draft, m); o.draft = A.cleanDraft("lpo", LPO, o.draft) as LpoDraft; }
  return { ...o, got: o.draft.lines.map((l) => [l.request_line_id, l.qty, l.unit_price]) };
};

test("LPO: '50kg' in the name is a size; the approved quantity stays", () => {
  for (const t of ["Cement OPC 50kg 18 from Al Noor", "Cement OPC 50kg at 18 from Al Noor", "cement 18 from al noor", "cement opc 50 18 from al noor", "Cement OPC 50kg at 18 dirham, from Al Noor"]) {
    const o = lpo([t]);
    assert.deepEqual(o.got, [[1, 100, 18]], t);
    assert.equal(o.draft.supplier_id, 1, t);
  }
});

test("LPO: a quantity said in the line's unit is used, and the change is said", () => {
  let o = lpo(["50 bags cement at 18 from al noor"]);
  assert.deepEqual(o.got, [[1, 50, 18]]);
  assert.match(o.reply, /Quantity of Cement OPC 50kg changed from 100 to 50 bags/);
  o = lpo(["cement 18 from al noor", "make cement 40"]);
  assert.deepEqual(o.got, [[1, 40, 18]]);
  o = lpo(["cement 18 from al noor", "cement 30 kg at 17"]);
  assert.deepEqual(o.got, [[1, 100, 17]]);
  assert.match(o.reply, /approved in bags, not kg/);
  o = lpo(["request 11", "20 blocks 3 each"]);
  assert.deepEqual(o.got[1], [2, 200, 3]);
  assert.match(o.reply, /The quantity stays 200 pieces/);
});

test("LPO: a price never lands on another line, and marble is not March", () => {
  let o = lpo(["request 11 from al noor", "cement 18, marble 25"]);
  assert.deepEqual(o.got, [[1, 100, 18], [2, 200, null], [3, 30, null]]);
  assert.equal(o.draft.delivery_date, null);
  assert.match(o.reply, /"Marble" is not on this LPO/);
  o = lpo(["request 11 from al noor", "white cement 25"]);
  assert.deepEqual(o.got.map((x) => x[2]), [null, null, null]);
  o = lpo(["request 11 from al noor", "steel bar 16mm 25"]);
  assert.deepEqual(o.got.map((x) => x[2]), [null, null, null]);
  o = lpo(["request 11 from al noor", "cement 18 aed blocks 3 aed steel 22 aed"]);
  assert.deepEqual(o.got.map((x) => x[2]), [18, 3, 22]);
  o = lpo(["request 11 from al noor", "cement 18 delivery 28 december"]);
  assert.equal(o.got[0][2], 18);
  assert.equal(o.draft.delivery_date?.slice(5), "12-28");
});

test("LPO: 'ok remove cement' and 'yes but from …' are changes; a plain yes saves", async () => {
  const ready = lpo(["request 11 from al noor, cement 18, blocks 3, steel 22"]).draft;
  assert.equal(ready.ask, "ready");
  let o = await chat("lpo", LPO, ["ok remove cement"], ready);
  assert.deepEqual((o.draft as LpoDraft).lines.map((l) => l.request_line_id), [2, 3]);
  assert.equal(o.draft.ask, "ready");
  o = await chat("lpo", LPO, ["yes but from gulf steel"], ready);
  assert.equal((o.draft as LpoDraft).supplier_id, 2);
  assert.equal(o.draft.ask, "ready");
  o = await chat("lpo", LPO, ["change the supplier to gulf steel"], ready);
  assert.equal((o.draft as LpoDraft).supplier_id, 2);
  assert.equal((await chat("lpo", LPO, ["yes please"], ready)).draft.ask, "send");
});

// ---------------------------------------------------------------- Gemini slow or strange
async function withGemini(fake: (init: any) => Promise<Response>, run: () => Promise<void>) {
  const keep = { key: process.env.GEMINI_API_KEY, fetch: globalThis.fetch };
  process.env.GEMINI_API_KEY = "test-key";
  globalThis.fetch = (async (_url: any, init: any) => fake(init)) as typeof fetch;
  try { await run(); } finally {
    globalThis.fetch = keep.fetch;
    if (keep.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = keep.key;
  }
}
const says = (text: unknown) => async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });

test("a Gemini that never answers is given up in a few seconds, and the person's own words are used", async () => {
  await withGemini(() => new Promise(() => {}), async () => {
    const t0 = Date.now();
    const o = await ask(FEW, "20 bags cement" + W);
    assert.ok(Date.now() - t0 < 6000);
    assert.deepEqual(lines(o), [[20, "bag", "Cement OPC 50kg"]]);
  });
  // The answer starts but its body never ends.
  await withGemini(async () => ({ ok: true, json: () => new Promise(() => {}) }) as unknown as Response, async () => {
    const t0 = Date.now();
    assert.equal(await geminiRewrite("20 bags cement for jvc", { lastQuestion: null, names: [] }), null);
    assert.ok(Date.now() - t0 < 6000);
  });
});

test("strange Gemini answers are not used", async () => {
  for (const bad of ["I'm sorry, I cannot understand the message.", "Thank you", 42, null, "", "x".repeat(900)]) {
    await withGemini(says(bad), async () => assert.deepEqual(lines(await ask(FEW, "20 bags cement" + W)), [[20, "bag", "Cement OPC 50kg"]], String(bad)));
  }
  await withGemini(async () => new Response("<html>", { status: 200 }), async () => assert.equal(lines(await ask(FEW, "20 bags cement" + W)).length, 1));
});

test("a yes from Gemini sends only when the person's own words change nothing", async () => {
  const ready = (await ask(FEW, "20 bags cement" + W)).draft;
  await withGemini(says("yes"), async () => {
    assert.equal((await chat("request", FEW, ["theek hai bhej do"], ready)).draft.ask, "send");
    const o = await chat("request", FEW, ["good but for tomorrow evening"], ready);
    assert.equal(o.draft.ask, "ready");
    assert.equal((o.draft as A.RequestDraft).when_time, "17:00");
    assert.equal((await chat("request", FEW, ["ok but not that one sir"], ready)).draft.ask, "ready");
  });
});

test("a request keeps at most 30 items, and says so", async () => {
  const many = Array.from({ length: 31 }, (_, i) => `${i + 2} ${"abcdefghijklmnopqrstuvwxyz"[i % 26].repeat(3)}${i > 25 ? "zz" : ""}`).join(", ");
  const o = await ask(FEW, many + W);
  assert.equal(lines(o).length, 30);
  assert.match(o.reply, /One request can have 30 items/);
});

// ---------------------------------------------------------------- found in the review of the work above
test("plurals of short words are the listed item: pipes, tiles, tapes", async () => {
  assert.deepEqual(lines(await ask(FULL, "10 pvc pipes 20mm, 5 pvc pipes 25mm" + W)), [[10, "length", "PVC pipe 20mm"], [5, "length", "PVC pipe 25mm"]]);
  for (const [a, b] of [["pipes", "pipe"], ["tiles", "tile"], ["tapes", "tape"], ["valves", "valve"], ["boxes", "box"], ["cables", "cable"]]) assert.ok(E.sameWord(a, b), a);
  assert.deepEqual(got(await chat("receive", po(["PVC pipe 20mm", "length", 30], ["Cement OPC 50kg", "bag", 50]), ["30 pvc pipes"])), { 1: 30 });
});

test("dozens, metres and bars are not another quantity", async () => {
  assert.equal(E.numberWords("2 dozen gloves"), "24 gloves");
  assert.equal(E.numberWords("half a dozen gloves"), "6 gloves");
  assert.equal(E.numberWords("2 hundred blocks"), "200 blocks");
  assert.equal(E.norm("LPO-2026-0006"), "lpo-2026-0006");
  const wire = dataOf([["Electrical cable 2.5mm", "roll"], ["Steel rebar 12mm", "ton"]]);
  assert.match((await ask(wire, "10 m electrical cable" + W)).reply, /in rolls, not m/);
  assert.match((await ask(wire, "100 steel bars 12mm" + W)).reply, /in tons, not pieces/); // never 100 tons
  assert.deepEqual(lines(await ask(wire, "2 tons steel bars 12mm" + W)), [[2, "ton", "Steel rebar 12mm"]]);
});

test("more and less count from the quantity already there, and it is said", async () => {
  const start = (await ask(FEW, "20 bags cement, 100 hollow blocks" + W)).draft;
  const say = async (t: string) => { const o = await chat("request", FEW, [t], start); return [lines(o)[0][0], (o.draft as A.RequestDraft).when_time]; };
  assert.deepEqual(await say("5 more cement"), [25, "08:00"]);
  assert.deepEqual(await say("add 10 bags cement"), [30, "08:00"]);
  assert.deepEqual(await say("increase cement by 5"), [25, "08:00"]); // not 5 o'clock
  assert.deepEqual(await say("reduce cement by 5"), [15, "08:00"]);
  assert.deepEqual(await say("change item 1 to 30"), [30, "08:00"]);
  assert.deepEqual(await say("change 20 to 30"), [30, "08:00"]);
  assert.deepEqual(await say("yes but 30 bags"), [30, "08:00"]);
  assert.match((await chat("request", FEW, ["5 more cement"], start)).reply, /changed from 20 to 25 bags/);
  assert.deepEqual(lines(await chat("request", FEW, ["i dont want cement"], start)), [[100, "pcs", "Hollow blocks"]]);
  assert.equal(((await chat("request", FEW, ["change the site"], start)).draft as A.RequestDraft).ask, "site");
});

test("which one: a quantity is not the weight in a name, and part of a name shortens the list", async () => {
  const a = await ask(FULL, "cement" + W, "50");
  assert.match(a.reply, /OK, 50\.\nWhich one do you mean/);
  assert.deepEqual(lines(await chat("request", FULL, ["1"], a.draft)), [[50, "bag", "Cement OPC 50kg"]]);
  assert.deepEqual(lines(await ask(FULL, "500 cement" + W, "no, 50", "2")), [[50, "bag", "White cement 40kg"]]);
  const gi = dataOf([["PVC pipe 20mm", "length"], ["PVC pipe 25mm", "length"], ["GI pipe 20mm", "length"]]);
  assert.deepEqual(lines(await ask(gi, "10 pipes" + W, "pvc", "25mm")), [[10, "length", "PVC pipe 25mm"]]);
});

test("receiving: missing goods are taken off, never written as what came", async () => {
  assert.deepEqual(got(await chat("receive", MIX, ["everything came but 10 blocks missing"])), { 1: 50, 2: 190 });
  assert.deepEqual(got(await chat("receive", MIX, ["45 cement, 5 bags missing"])), { 1: 45 });
  assert.deepEqual(got(await chat("receive", MIX, ["all came except 5 blocks broken"])), { 1: 50, 2: [195, 5] });
  const o = await chat("receive", MIX, ["everything came", "main store bay 2", "cement did not come"]);
  assert.equal((o.draft as A.ReceiveDraft).location, "Main Store Bay 2");
  assert.deepEqual(got(o), { 1: 0, 2: 200 });
});

test("receiving: a corrected reject keeps the total, and never goes over what was ordered", async () => {
  assert.deepEqual(got(await chat("receive", MIX, ["50 bags cement 2 wet", "main store", "no 3 wet"])), { 1: [47, 3] });
  assert.deepEqual(got(await chat("receive", MIX, ["50 bags cement", "main store", "2 wet"])), { 1: [48, 2] });
});

test("receiving: a question left open is asked again before anything can be saved", async () => {
  const kinds = po(["Hollow blocks 8 inch", "pcs", 100], ["Solid blocks 4 inch", "pcs", 100], ["Cement OPC 50kg", "bag", 50]);
  let o = await chat("receive", kinds, ["80 blocks, 50 cement", "main store"]);
  assert.equal(o.ready, false);
  assert.match(o.reply, /Which item are the 80\?/);
  assert.equal(o.quick?.length, 2);
  assert.deepEqual(got(await chat("receive", kinds, ["4 inch"], o.draft)), { 2: 80, 3: 50 });
  assert.deepEqual(got(await chat("receive", kinds, [o.quick![0].say], o.draft)), { [/Solid/.test(o.quick![0].label) ? 2 : 1]: 80, 3: 50 });
  o = await chat("receive", kinds, ["all came but 2 torn", "main store"]);
  assert.equal(o.ready, false);
  assert.deepEqual(got(await chat("receive", kinds, ["cement"], o.draft)), { 1: 100, 2: 100, 3: [48, 2] });
  o = await chat("receive", kinds, ["40 kg cement, 80 solid blocks", "main store"]);
  assert.equal(o.ready, false);
  assert.match(o.reply, /How many bags of Cement OPC 50kg/);
});

test("receiving: the place is a place and a number is a number", async () => {
  const at = async (...m: string[]) => { const o = await chat("receive", MIX, m); return [(o.draft as A.ReceiveDraft).location, got(o)]; };
  assert.deepEqual(await at("50 cement at main store near gate 2"), ["Main Store Near Gate 2", { 1: 50 }]);
  assert.deepEqual(await at("50 cement", "only 45"), [null, { 1: 45 }]);
  assert.deepEqual(await at("50 cement", "block 5"), ["Block 5", { 1: 50 }]);
  assert.equal(((await chat("receive", MIX, ["50 cement dn 4567 placed at main store", "yes but dn is 4568"])).draft as A.ReceiveDraft).dn_ref, "4568");
  assert.deepEqual(got(await chat("receive", po(["Steel rebar 12mm", "ton", 5], ["Steel rebar 16mm", "ton", 5]), ["4 ton 12mm, 5 ton 16mm"])), { 1: 4, 2: 5 });
  assert.deepEqual(got(await chat("receive", po(["Water", "ltr", 100], ["Nails", "box", 10]), ["10 boxes nails 60 liters water"])), { 1: 60, 2: 10 });
});

test("stock: the change is kept while it asks which item, and stays a take-off", async () => {
  const data: A.StockData = { stores: [{ id: 1, name: "JVC", store: "JVC Store", canChange: true }],
    items: ([["Cement OPC 50kg", "bag"], ["White cement 40kg", "bag"], ["Safety helmet", "pcs"]] as const).map(([name, unit], i) => ({ id: i + 1, name, unit, tool: false, reorder: 0, bal: { 1: 100 } })) };
  const end = (o: Out) => { const d = o.draft as A.StockDraft; return [d.item_id, d.qty, d.ask]; };
  let o = await chat("stock", data, ["used 5 cement"]);
  assert.deepEqual(o.quick?.map((q) => q.label), ["Cement OPC 50kg", "White cement 40kg"]);
  assert.deepEqual(end(await chat("stock", data, ["2"], o.draft)), [2, -5, "ready"]);
  assert.deepEqual(end(await chat("stock", data, ["opc"], o.draft)), [1, -5, "ready"]);
  assert.deepEqual(end(await chat("stock", data, ["used 5 kg cement", "1", "5"])), [1, -5, "ready"]); // was 5 more
  o = await chat("stock", { ...data, items: [data.items[0]] }, ["5 white cement damaged"]);
  assert.match(o.reply, /Do you mean Cement OPC 50kg\?/);
  assert.equal(o.ready, false);
  assert.deepEqual(end(await chat("stock", data, ["2 bags opc cement torn"])), [1, -2, "ready"]);
  assert.deepEqual(end(await chat("stock", data, ["found 20 opc cement", "no damaged"])), [1, -20, "ready"]);
  assert.deepEqual(end(await chat("stock", data, ["take off 5 opc cement", "returned to supplier"])), [1, -5, "ready"]);
});

test("a Gemini answer that drops an item is not used", async () => {
  await withGemini(says("20 bags Cement OPC 50kg, for JVC, tomorrow 8 am"), async () => {
    assert.equal(lines(await ask(FEW, "20 bags cement, 5 boxes nails" + W)).length, 2);
  });
  await withGemini(says("30 bags Cement OPC 50kg"), async () => assert.equal(await geminiRewrite("20 cement nahi nahi 30", { lastQuestion: null, names: [] }), "30 bags Cement OPC 50kg"));
  await withGemini(says("20 bags Cement, tomorrow 5 pm"), async () => assert.ok(await geminiRewrite("20 cement kal 17:00 baje", { lastQuestion: null, names: [] })));
});
