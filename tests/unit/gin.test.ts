// lib/gin.ts: the Goods Issue Note (getGin, ginLines, ginsForRequest, ginHtml), with GINs made by issueGin /
// signGin in lib/mr.ts — including goods that came in on a PO.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import * as gin from "../../lib/gin";
import { one, run, val } from "../../lib/db";
import { year, daysFromToday } from "../../lib/time";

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
/** Item rows in the ITEMS ISSUED table (header row left out). */
const itemRows = (html: string) => (html.split("ITEMS ISSUED")[1].split("ISSUE STATUS")[0].match(/<tr>/g) || []).length - 1;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");

/** A request whose lines are all In Stock (cement 120 bags, rebar 5 t are in the JVC store from the seed).
 *  Submit → stock check; lines found in stock need no approval. */
async function inStock(lines: { description: string; unit: string; qty: number }[], o: Record<string, unknown> = {}) {
  const rid = (await mr.saveDraft(await H.eng(), null, H.header(o), lines.map((l) => ({ ...l, est_price: 10 })))).id!;
  await mr.submitRequest(await H.eng(), rid);
  const ls = await q.getLines(rid);
  for (const l of ls) await mr.stockCheck(await H.store(), l.id, { result: "auto" });
  const after = await q.getLines(rid);
  assert.ok(after.every((l) => l.status === "in_stock" && l.approved_by === null), "in stock, no approval");
  return { rid, lines: after };
}
const supplier = async () => Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", H.madar));
/** A request line not in stock: stock check → the one approval (optionally less than asked) → LPO (no second approval) → received. */
async function deliveredLine(qty = 6, approve?: number) {
  const rid = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Bitumen primer", unit: "pail", qty, est_price: 30 }])).id!;
  await mr.submitRequest(await H.eng(), rid);
  const l = (await q.getLines(rid))[0];
  await mr.stockCheck(await H.store(), l.id, { result: "buy" });
  assert.equal((await q.getLine(l.id, H.madar)).status, "pending_approval");
  await mr.approve(await H.test(), rid, [{ line_id: l.id, action: "approve", qty: approve }]);
  const bought = approve ?? qty;
  const po = (await mr.createPo(await H.coord(), { site_id: await H.site("JVC"), supplier_id: await supplier() }, [{ request_line_id: l.id, qty: bought, unit_price: 28 }])).id!;
  assert.equal((await q.getPo(po, H.madar)).status, "approved", "request lines were already approved: no purchase approval");
  await mr.receive(await H.store(), po, { location: "Yard" }, [{ po_line_id: (await q.getPoLines(po))[0].id, qty: bought }]);
  assert.equal((await q.getLine(l.id, H.madar)).status, "delivered");
  return { rid, po, line: await q.getLine(l.id, H.madar) };
}

test("getGin / ginLines / ginsForRequest: nothing for unknown ids or another company", async () => {
  assert.equal(await gin.getGin(99999, H.madar), undefined);
  assert.deepEqual(await gin.ginLines(99999), []);
  assert.deepEqual(await gin.ginsForRequest(99999), []);
  assert.equal(await gin.ginHtml(99999, H.madar), "");
  const { rid, lines } = await inStock([{ description: "Cement OPC 50kg", unit: "bag", qty: 5 }]);
  await mr.issueGin(await H.store(), { request_id: rid, location: "GF", lines: [{ line_id: lines[0].id }] });
  const g = (await gin.ginsForRequest(rid))[0];
  assert.equal(await gin.getGin(g.id, await H.company("AL MANKHOOL")), undefined);
  assert.equal(await gin.ginHtml(g.id, await H.company("AL MANKHOOL")), "");
});

test("GIN data: number per site, lines, partial then full, issued by, request details", async () => {
  const { rid, lines } = await inStock([{ description: "Cement OPC 50kg", unit: "bag", qty: 10 }, { description: "Steel rebar 12mm", unit: "ton", qty: 2 }]);
  const r1 = await mr.issueGin(await H.store(), { request_id: rid, location: "GF slab", department: "Civil", cost_code: "CC-12", received_by: "Ravi", notes: "Handle with care",
    lines: [{ line_id: lines[0].id, spec: "OPC 42.5", remarks: "first pour" }] });
  assert.match(r1.notice!, new RegExp(`^Issued 10 bag to GF slab\\. GIN-JVC-${year()}-0001 created\\.$`));
  const list = await gin.ginsForRequest(rid);
  assert.equal(list.length, 1);
  assert.equal(list[0].issue_status, "partial");
  assert.equal(list[0].n_lines, 1);
  assert.equal(list[0].issued_by_name, "Store Keeper (demo)");
  assert.equal(list[0].source_store, null);
  const g = await gin.getGin(list[0].id, H.madar);
  assert.equal(g.number, `GIN-JVC-${year()}-0001`);
  assert.equal(g.req_number, (await q.getRequest(rid, H.madar)).number);
  assert.equal(g.site_code, "JVC");
  assert.equal(g.store_name, "JVC Store");
  assert.equal(g.requester_name, "Site Engineer (demo)");
  assert.equal(g.received_by_name, "Ravi");
  assert.equal(g.cost_code, "CC-12");
  assert.equal(g.department, "Civil");
  const gl = await gin.ginLines(g.id);
  assert.deepEqual(gl.map((l: any) => [l.description, l.spec, l.unit, l.qty_requested, l.qty_issued, l.balance, l.remarks]),
    [["Cement OPC 50kg", "OPC 42.5", "bag", 10, 10, 0, "first pour"]]);
  await mr.issueGin(await H.store(), { request_id: rid, location: "Columns", lines: [{ line_id: lines[1].id }] });
  const g2 = (await gin.ginsForRequest(rid))[1];
  assert.equal(g2.number, `GIN-JVC-${year()}-0002`);
  assert.equal(g2.issue_status, "full");
  assert.equal(g2.received_by_name, "Site Engineer (demo)", "defaults to the requester");
});

test("ginHtml: header fields, item rows, balance only when partial, filler to 8 rows, status boxes, notes", async () => {
  const { rid, lines } = await inStock([{ description: "Cement OPC 50kg", unit: "bag", qty: 10 }, { description: "Steel rebar 12mm", unit: "ton", qty: 2 }]);
  await mr.issueGin(await H.store(), { request_id: rid, location: "GF slab", department: "Civil", cost_code: "CC-12", received_by: "Ravi", notes: "Handle with care",
    lines: [{ line_id: lines[0].id, spec: "OPC 42.5" }] });
  const g = (await gin.ginsForRequest(rid))[0];
  await run("UPDATE mr_gins SET created_at='2026-12-19 09:30:00' WHERE id=?", g.id);
  await run("UPDATE mr_requests SET submitted_at='2026-12-18 08:00:00' WHERE id=?", rid);
  const html = await gin.ginHtml(g.id, H.madar);
  const t = text(html);
  for (const s of ["GOODS ISSUE NOTE (GIN)", `GIN No.: ${g.number}`, "Date (DD/MM/YYYY): 19/12/2026", "Issuing Store: JVC Store", "Store Code: JVC",
    `MRF No.: ${(await q.getRequest(rid, H.madar)).number}`, "MRF Date: 18/12/2026", "Project / Requester: JVC School Project / Site Engineer (demo)",
    "Cost Code / Location: CC-12 / GF slab", "Department / Trade: Civil", "Cement OPC 50kg", "OPC 42.5", "Handle with care",
    "Issued By (Storekeeper) Store Keeper (demo) Issued in the app 19/12/2026", "Received By (Requester / Site Rep) Ravi",
    "File this GIN together with the originating MRF"]) assert.ok(t.includes(s), `missing “${s}”`);
  // 1 item row + 7 blank rows numbered to 8
  assert.equal(itemRows(html), 8);
  // partial issue box ticked
  assert.match(html, /✓<\/span>Partial Issue/);
  assert.doesNotMatch(html, /✓<\/span>Full Issue/);
  assert.doesNotMatch(html, /✓<\/span>Transferred/);
  assert.ok(!t.includes("Location check"), "no GPS line: the place is the typed location only");
});

test("ginHtml: a GIN with more than 8 lines has no filler rows", async () => {
  const nine = Array.from({ length: 9 }, () => ({ description: "Cement OPC 50kg", unit: "bag", qty: 1 }));
  const { rid, lines } = await inStock(nine);
  await mr.issueGin(await H.store(), { request_id: rid, location: "GF", lines: lines.map((l) => ({ line_id: l.id })) });
  const html = await gin.ginHtml((await gin.ginsForRequest(rid))[0].id, H.madar);
  assert.equal(itemRows(html), 9);
  assert.match(html, /✓<\/span>Full Issue/);
});

test("ginHtml: tools show the return date; transfers show the source store and note", async () => {
  const OTHER = await H.site("AYL");
  const vib = await H.item("Concrete vibrator");
  await mr.stockMove(await H.coord(), { item_id: vib, site_id: OTHER, kind: "adjust", qty: 1, reason: "Opening" });
  const rid = (await mr.saveDraft(await H.eng(), null, H.header({ type: "tool" }), [{ description: "Concrete vibrator", unit: "pcs", qty: 1, est_price: 100 }])).id!;
  await mr.submitRequest(await H.eng(), rid);
  const l = (await q.getLines(rid))[0];
  await mr.stockCheck(await H.store(), l.id, { result: "buy" }); // the JVC store has none: issue from Ayla instead
  await run("UPDATE mr_request_lines SET status='in_stock', stock_qty=1, item_id=? WHERE id=?", vib, l.id);
  const due = daysFromToday(7);
  await mr.issueGin(await H.coord(), { request_id: rid, location: "Basement", source_site_id: OTHER, transfer_note: "TN-7", lines: [{ line_id: l.id, expected_return: due }] });
  const g = (await gin.ginsForRequest(rid))[0];
  assert.equal(g.source_store, "Ayla Store");
  const t = text(await gin.ginHtml(g.id, H.madar));
  assert.ok(t.includes("Issuing Store: Ayla Store"));
  assert.ok(t.includes("Store Code: AYL"));
  assert.ok(t.includes("Source Store (if transferred): Ayla Store"));
  assert.ok(t.includes("Transfer Note No.: TN-7"));
  assert.ok(t.includes(`return by ${due.split("-").reverse().join("/")}`));
  assert.match(await gin.ginHtml(g.id, H.madar), /✓<\/span>Transferred from other store/);
});

test("ginHtml: delivered PO goods issued on a GIN", async () => {
  const { rid, line: l } = await deliveredLine(6);
  await mr.issueGin(await H.store(), { request_id: rid, location: "Roof", lines: [{ line_id: l.id }] });
  const g = (await gin.ginsForRequest(rid))[0];
  const gl = (await gin.ginLines(g.id))[0];
  assert.equal(gl.qty_issued, 6);
  assert.equal(gl.remarks, null);
  assert.equal(g.issue_status, "full");
  assert.ok(text(await gin.ginHtml(g.id, H.madar)).includes("Bitumen primer"));
});

test("GIN line: goods bought for less than asked (approved 4 of 6) say so in the remarks", async () => {
  const { rid, line: l } = await deliveredLine(6, 4);
  await mr.issueGin(await H.store(), { request_id: rid, location: "Roof", lines: [{ line_id: l.id, remarks: "roof only" }] });
  const gl = (await gin.ginLines((await gin.ginsForRequest(rid))[0].id))[0];
  assert.deepEqual([gl.qty_requested, gl.qty_issued, gl.balance, gl.remarks], [6, 4, 0, "roof only; approved 4 of 6"]);
});

test("issuing is optional: in-stock lines close without a GIN, kept in store, stock stays and is free again", async () => {
  const cement = await H.item("Cement OPC 50kg");
  const { rid, lines } = await inStock([{ description: "Cement OPC 50kg", unit: "bag", qty: 30 }, { description: "Cement OPC 50kg", unit: "bag", qty: 5 }]);
  await mr.issueGin(await H.store(), { request_id: rid, location: "GF", lines: [{ line_id: lines[1].id }] });
  assert.equal(await q.freeStock(cement, await H.site("JVC")), 85, "115 in the store, 30 promised to line 1");
  const r = await mr.closeRequest(await H.store(), rid);
  assert.match(r.notice!, /closed\. 1 line\(s\) not issued stay in JVC Store\.$/);
  assert.deepEqual((await q.getLines(rid)).map((l) => l.status), ["kept_in_store", "issued"]);
  assert.equal(await q.balance(cement, await H.site("JVC")), 115, "nothing left the store for the kept line");
  assert.equal(await q.freeStock(cement, await H.site("JVC")), 115, "the kept stock is free for other requests");
  assert.equal((await gin.ginsForRequest(rid)).length, 1, "no GIN for the kept line");
  assert.equal(q.requestStatus(await q.getRequest(rid, H.madar), await q.getLines(rid)), "closed");
});

test("issuing is optional: delivered PO goods can stay in the store when the request is closed", async () => {
  const { rid, line: l } = await deliveredLine(6);
  const primer = l.item_id;
  assert.equal(await q.freeStock(primer, await H.site("JVC")), 0, "the delivered goods are held for the line");
  await mr.closeRequest(await H.store(), rid);
  assert.equal((await q.getLine(l.id, H.madar)).status, "kept_in_store");
  assert.equal(await q.balance(primer, await H.site("JVC")), 6);
  assert.equal(await q.freeStock(primer, await H.site("JVC")), 6);
  assert.equal((await gin.ginsForRequest(rid)).length, 0);
  await refuses(async () => await mr.issueGin(await H.store(), { request_id: rid, location: "GF", lines: [{ line_id: l.id }] }), /This request is closed/);
});

test("ginHtml: user text is escaped; a signature is drawn only when it is a PNG data URL", async () => {
  const { rid, lines } = await inStock([{ description: "Cement OPC 50kg", unit: "bag", qty: 1 }, { description: "Cement OPC 50kg", unit: "bag", qty: 1 }]);
  await mr.issueGin(await H.store(), { request_id: rid, location: "<b>GF</b>", received_by: `Ravi "R" <x>`, notes: "<script>1</script>", signature: "data:image/png;base64,AAAA",
    lines: [{ line_id: lines[0].id, spec: "<i>s</i>", remarks: "a & b" }] });
  const g = (await gin.ginsForRequest(rid))[0];
  const html = await gin.ginHtml(g.id, H.madar);
  assert.ok(!html.includes("<script>") && !html.includes("<b>GF</b>") && !html.includes("<i>s</i>"));
  assert.ok(html.includes("&lt;b&gt;GF&lt;/b&gt;"));
  assert.ok(html.includes("a &amp; b"));
  assert.ok(html.includes(`<img src="data:image/png;base64,AAAA" alt="Signature of Ravi &quot;R&quot; &lt;x&gt;"`));
  await mr.issueGin(await H.store(), { request_id: rid, location: "GF", signature: "javascript:alert(1)", lines: [{ line_id: lines[1].id }] });
  const g2 = (await gin.ginsForRequest(rid))[1];
  assert.ok(!(await gin.ginHtml(g2.id, H.madar)).includes("<img"));
});

test("signGin: verify (coordinator / admin) and authorise (admin) appear on the GIN, once each", async () => {
  const { rid, lines } = await inStock([{ description: "Cement OPC 50kg", unit: "bag", qty: 1 }]);
  await mr.issueGin(await H.store(), { request_id: rid, location: "GF", lines: [{ line_id: lines[0].id }] });
  const id = (await gin.ginsForRequest(rid))[0].id;
  await refuses(async () => await mr.signGin(await H.store(), id, "verify"), /Only a coordinator \(site supervisor\) or the admin verifies a GIN/);
  await refuses(async () => await mr.signGin(await H.coord(), 99999, "verify"), /GIN not found/);
  await refuses(async () => await mr.signGin(await H.ctx("coordinator@demo.local", await H.company("AL MANKHOOL")), id, "verify"), /GIN not found/);
  let t = text(await gin.ginHtml(id, H.madar));
  assert.ok(!t.includes("Verified in the app") && !t.includes("Authorised in the app"));
  await mr.signGin(await H.coord(), id, "verify");
  await refuses(async () => await mr.signGin(await H.test(), id, "verify"), /Already verified/);
  await refuses(async () => await mr.signGin(await H.coord(), id, "authorise"), /Only the store admin \/ manager \(Owner\/Admin\) authorises a GIN/);
  assert.equal((await mr.signGin(await H.test(), id, "authorise")).notice, `${(await gin.getGin(id, H.madar)).number} authorised.`);
  await refuses(async () => await mr.signGin(await H.test(), id, "authorise"), /Already authorised/);
  const g = await gin.getGin(id, H.madar);
  assert.equal(g.verified_by_name, "Coordinator (demo)");
  assert.equal(g.authorised_by_name, "Test");
  t = text(await gin.ginHtml(id, H.madar));
  assert.ok(t.includes("Verified By (Site Supervisor, if delivered) Coordinator (demo) Verified in the app"));
  assert.ok(t.includes("Authorised By (Store Admin / Manager) Test Authorised in the app"));
  assert.ok(await one<any>("SELECT 1 x FROM mr_history WHERE entity='request' AND entity_id=? AND action='GIN authorised'", rid));
});

test("ginHtml: no GPS line even if an old GIN carries a position", async () => {
  await run("UPDATE mr_sites SET lat=25.0605, lng=55.2003, radius_m=250 WHERE id=?", await H.site("JVC"));
  const { rid, lines } = await inStock([{ description: "Cement OPC 50kg", unit: "bag", qty: 1 }]);
  await mr.issueGin(await H.store(), { request_id: rid, location: "GF", gps: { lat: "25.0606", lng: "55.2004", accuracy: "12" }, lines: [{ line_id: lines[0].id }] });
  const html = await gin.ginHtml((await gin.ginsForRequest(rid))[0].id, H.madar);
  assert.doesNotMatch(text(html), /Location check/);
  assert.doesNotMatch(html, /25\.060600, 55\.200400/);
});
