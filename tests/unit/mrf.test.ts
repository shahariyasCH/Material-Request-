// The printed / emailed Material Request Form (lib/mrf.ts): fields present, quantities, filler rows, shelf life,
// approval names from the history, only-some-lines mode, the reference page and the footer.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { mrfFooter, mrfHtml } from "../../lib/mrf";
import { run } from "../../lib/db";

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => {
  await freshDb();
  H = await helpers();
});
const text = (html: string) => html.replace(/<span class="mr-lbl"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
/** Rows of the "Material Details" table (header left out). */
const materialRows = (html: string) => (html.split("Material Details")[1].split("Delivery &amp; Offloading")[0].match(/<tr[ >]/g) || []).length - 1;

async function draft(lines: any[] = [{ description: "Cement OPC 50kg", unit: "bag", qty: 50, est_price: 18, location_of_use: "GF slab", purpose: "Slab" }], o: Record<string, unknown> = {}) {
  return (await mr.saveDraft(await H.eng(), null, H.header({ required_by: "2026-12-22T09:00", ...o }), lines)).id!;
}

test("mrfFooter: site name and number when there is one", () => {
  assert.equal(mrfFooter({ site_name: "JVC School Project", number: "MRF-JVC-2026-0001", id: 1 }), "Material Request Form (MRF) — JVC School Project · MRF-JVC-2026-0001");
  assert.equal(mrfFooter({ site_name: "JVC School Project", number: null, id: 7 }), "Material Request Form (MRF) — JVC School Project");
});

test("mrfHtml: empty for an unknown request or a request of another company", async () => {
  const id = await draft();
  assert.equal(await mrfHtml(99999, H.madar), "");
  assert.equal(await mrfHtml(id, await H.company("AL MANKHOOL")), "");
});

test("mrfHtml (draft): title, date, Draft #id as the number, requester, required by, delivery location", async () => {
  await run("UPDATE users SET job_title='Site Engineer' WHERE id=?", (await H.eng()).who.id); // the role comes from the account
  const id = await draft(undefined, { delivery_location: "Gate 2 / store" });
  await run("UPDATE mr_requests SET created_at='2026-11-19 08:15:00' WHERE id=?", id);
  const t = text(await mrfHtml(id, H.madar));
  for (const s of ["Material Request Form (MRF) — JVC School Project", "19 November 2026", `MRF No.: Draft #${id}`,
    "Requested by (name & role) Site Engineer (demo) — Site Engineer", "Delivery location at site (gate / store / floor / zone) Gate 2 / store",
    `Material Request Form (MRF) — JVC School Project · Draft #${id}`]) assert.ok(t.includes(s), `missing “${s}”`);
  assert.match(t, /Date & time required for delivery \d{1,2} \w{3} \d{4} 09:00/);
});

test("mrfHtml (submitted): the MRF number and submitted date are used", async () => {
  const id = await draft();
  await mr.submitRequest(await H.eng(), id);
  await run("UPDATE mr_requests SET submitted_at='2026-12-01 10:00:00' WHERE id=?", id);
  const req = await q.getRequest(id, H.madar);
  const t = text(await mrfHtml(id, H.madar));
  assert.ok(t.includes(`MRF No.: ${req.number}`));
  assert.ok(t.includes("Date raised: 1 December 2026"));
});

test("mrfHtml: project reference shown with the project", async () => {
  await run("UPDATE mr_sites SET project_ref='PRJ-77' WHERE id=?", await H.site("JVC"));
  assert.ok(text(await mrfHtml(await draft(), H.madar)).includes("Project: JVC School Project — PRJ-77"));
});

test("mrfHtml: line details and filler rows up to 5", async () => {
  const id = await draft();
  const html = await mrfHtml(id, H.madar);
  const t = text(html);
  assert.ok(t.includes("1 Cement OPC 50kg bag 50 GF slab Slab"));
  assert.equal(materialRows(html), 5, "1 line + 4 blank rows");
  const six = Array.from({ length: 6 }, (_, i) => ({ description: `Item ${i}`, unit: "pcs", qty: 1, est_price: 1 }));
  assert.equal(materialRows(await mrfHtml(await draft(six), H.madar)), 6, "no filler past 5");
});

test("mrfHtml: quantity cell shows rejected, and the approved quantity when it differs", async () => {
  const id = await draft([
    { description: "Sand", unit: "bag", qty: 10, est_price: 3 },
    { description: "Gravel", unit: "bag", qty: 10, est_price: 3 },
    { description: "Lime", unit: "bag", qty: 4, est_price: 3 },
  ]);
  await mr.submitRequest(await H.eng(), id);
  const [a, b, c] = await q.getLines(id);
  // none of them is in stock: the stock check sends them to the one approval, where the approver may lower or reject
  for (const l of [a, b, c]) await mr.stockCheck(await H.store(), l.id, { result: "auto" });
  assert.ok((await q.getLines(id)).every((l) => l.status === "pending_approval"));
  await mr.approve(await H.test(), id, [{ line_id: a.id, action: "approve", qty: 7.5 }, { line_id: b.id, action: "reject", reason: "No" }, { line_id: c.id, action: "approve" }]);
  const t = text(await mrfHtml(id, H.madar));
  assert.ok(t.includes("Sand bag 10 approved 7.5"));
  assert.ok(t.includes("Gravel bag 10 rejected"));
  assert.ok(t.includes("Lime bag 4 "));
  assert.ok(!t.includes("approved 4"), "same as asked: no note");
});

test("mrfHtml: the stock item name is shown when it differs from the description", async () => {
  const id = await draft([{ description: "Portland cement", unit: "bag", qty: 2, est_price: 3 }]);
  const lid = (await q.getLines(id))[0].id;
  await run("UPDATE mr_request_lines SET item_id=? WHERE id=?", await H.item("Cement OPC 50kg"), lid);
  assert.ok(text(await mrfHtml(id, H.madar)).includes("Portland cement Stock item: Cement OPC 50kg"));
  const same = await draft([{ description: "Cement OPC 50kg", unit: "bag", qty: 2, est_price: 3 }]);
  assert.ok(!text(await mrfHtml(same, H.madar)).includes("Stock item:"));
});

test("mrfHtml: delivery and offloading, access yes / no / not answered", async () => {
  const html = await mrfHtml(await draft(undefined, { vehicle_type: "Flatbed", offloading_method: "Forklift", offloading_crew: "2 labourers", access_checked: "yes", storage_location: "Bay 3" }), H.madar);
  const t = text(html);
  for (const s of ["Flatbed", "Forklift", "2 labourers", "Storage location on arrival Bay 3", "[x] Yes [ ] No"]) assert.ok(t.includes(s), s);
  assert.ok(text(await mrfHtml(await draft(undefined, { access_checked: "no" }), H.madar)).includes("[ ] Yes [x] No"));
  assert.ok(text(await mrfHtml(await draft(undefined, { access_checked: "" }), H.madar)).includes("Access/route checked clear (scaffolding, ramps, overhead) [ ] Yes [ ] No"));
});

test("mrfHtml: shelf-life columns filled only for lines with expiry", async () => {
  const id = await draft([
    { description: "Bitumen primer", unit: "pail", qty: 2, est_price: 3, has_expiry: "1", shelf_life: "12 months", storage_condition: "Shade", expiry_risk: "Skins over" },
    { description: "Rebar", unit: "ton", qty: 1, est_price: 3, has_expiry: "", shelf_life: "ignored" },
  ]);
  const t = text(await mrfHtml(id, H.madar));
  assert.ok(t.includes("Bitumen primer [x] Yes [ ] No 12 months Shade Skins over"));
  assert.ok(t.includes("Rebar [ ] Yes [x] No"));
  assert.ok(!t.includes("ignored"));
});

test("mrfHtml: approval table names who submitted, checked stock and (after the stock check) approved to buy", async () => {
  const id = await draft([{ description: "Cement OPC 50kg", unit: "bag", qty: 50, est_price: 18 }, { description: "Bitumen primer", unit: "pail", qty: 2, est_price: 30 }]);
  let t = text(await mrfHtml(id, H.madar));
  assert.ok(t.includes("Requested by (Site Engineer/Foreman) Checked by (Store/Procurement) Approved by"), "all blank on a draft");
  await mr.submitRequest(await H.eng(), id);
  const [cement, primer] = await q.getLines(id);
  await mr.stockCheck(await H.store(), cement.id, { result: "auto" }); // in stock: no approval needed
  await mr.stockCheck(await H.store(), primer.id, { result: "auto" }); // not in stock: waits for the one approval
  t = text(await mrfHtml(id, H.madar));
  assert.match(t, /Requested by \(Site Engineer\/Foreman\) Site Engineer \(demo\) \d{1,2} \w{3} \d{4} \d\d:\d\d/);
  assert.match(t, /Checked by \(Store\/Procurement\) Store Keeper \(demo\) \d{1,2} \w{3} \d{4} \d\d:\d\d/);
  assert.ok(t.includes("Approved by (Project Manager / Eng. Bayat for consultant-approved items) "), "approver still blank before the approval");
  assert.doesNotMatch(t, /Approved by \(Project Manager \/ Eng\. Bayat for consultant-approved items\) Test/);
  await mr.approve(await H.test(), id, [{ line_id: primer.id, action: "approve" }]);
  t = text(await mrfHtml(id, H.madar));
  assert.match(t, /Approved by \(Project Manager \/ Eng\. Bayat for consultant-approved items\) Test \d{1,2} \w{3} \d{4} \d\d:\d\d/);
});

test("mrfHtml: a request found all in stock has no approver (none is needed)", async () => {
  const id = await draft();
  await mr.submitRequest(await H.eng(), id);
  await mr.stockCheck(await H.store(), (await q.getLines(id))[0].id, { result: "auto" });
  assert.equal((await q.getLines(id))[0].status, "in_stock");
  const t = text(await mrfHtml(id, H.madar));
  assert.match(t, /Checked by \(Store\/Procurement\) Store Keeper \(demo\)/);
  assert.doesNotMatch(t, /Approved by \(Project Manager \/ Eng\. Bayat for consultant-approved items\) Test/);
});

test("mrfHtml onlyStatuses: lists only those lines", async () => {
  const id = await draft([{ description: "Sand", unit: "bag", qty: 1, est_price: 3 }, { description: "Gravel", unit: "bag", qty: 1, est_price: 3 }]);
  await mr.submitRequest(await H.eng(), id);
  const [a, b] = await q.getLines(id);
  for (const l of [a, b]) await mr.stockCheck(await H.store(), l.id, { result: "buy" });
  await mr.approve(await H.test(), id, [{ line_id: a.id, action: "approve" }]);
  const html = await mrfHtml(id, H.madar, { onlyStatuses: ["pending_approval"] });
  const t = text(html);
  assert.ok(t.includes("Gravel") && !t.includes("Sand"));
  assert.equal(materialRows(html), 5);
  assert.ok(!text(await mrfHtml(id, H.madar, { onlyStatuses: [] })).includes("Gravel"));
});

test("mrfHtml reference: shelf-life reference and notes instead of the footer line", async () => {
  const id = await draft();
  const plain = text(await mrfHtml(id, H.madar));
  const ref = text(await mrfHtml(id, H.madar, { reference: true }));
  assert.ok(!plain.includes("Reference: Typical Shelf Life"));
  assert.ok(ref.includes("Reference: Typical Shelf Life of Materials Used at JVC Site"));
  assert.ok(ref.includes("OPC/cement bags") && ref.includes("Rebar No expiry"));
  assert.ok(ref.includes("A few practical notes:"));
  assert.ok(plain.includes(`· Draft #${id}`) && !ref.includes(`· Draft #${id}`), "the footer line is printed by the page footer instead");
});

test("mrfHtml: user text is escaped", async () => {
  await run(`UPDATE users SET job_title='"PM"' WHERE id=?`, (await H.eng()).who.id);
  const id = await draft([{ description: "<img src=x onerror=1>", unit: "pcs", qty: 1, est_price: 1, purpose: "a & <b>" }], { delivery_location: "<script>x</script>" });
  const html = await mrfHtml(id, H.madar);
  assert.ok(!html.includes("<img src=x") && !html.includes("<script>x") && !html.includes("a & <b>"));
  assert.ok(html.includes("a &amp; &lt;b&gt;"));
  assert.ok(html.includes("&lt;img src=x onerror=1&gt;"));
  assert.ok(html.includes("&quot;PM&quot;"));
});
