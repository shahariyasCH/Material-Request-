// Ask AI (lib/ai.ts): the read-only lookups Gemini uses, the question loop (against a stand-in Gemini server), the
// key check, and who may open it.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { run, val } from "../../lib/db";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import { TOOLS, askAi, docsFrom, geminiStatus, allowAsk, uaeSuppliers, visualFrom } from "../../lib/ai";
import { heardName } from "../../lib/wake";

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => { await freshDb(); H = await helpers(); });

/** Plywood approved to buy and on an LPO sent to Al Noor (the Stock agent checks stock on submit). */
async function sentPo() {
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  const id = (await mr.saveDraft(await H.eng(), null, H.header({ type: "material" }), [{ description: "Plywood 18mm", unit: "sheet", qty: 5, est_price: 10 }])).id!;
  await mr.submitRequest(await H.eng(), id);
  const lid = (await q.getLines(id))[0].id;
  await mr.approve(await H.test(), id, [{ line_id: lid, action: "approve" }]);
  const sup = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));
  const po = await mr.createPo(await H.coord(), { site_id: H.jvc, supplier_id: sup, payment_terms: "Cash" }, [{ request_line_id: lid, qty: 5, unit_price: 40 }]);
  if ((await q.getPo(po.id!, H.madar)).status === "approved") await mr.poTransition(await H.coord(), po.id!, "sent");
  return { reqId: id, poId: po.id! };
}

test("lookups: every one runs on the company's data and gives links to pages and PDFs", async () => {
  const { reqId, poId } = await sentPo();
  const reqNo = String(await val("SELECT number FROM mr_requests WHERE id=?", reqId));
  const poNo = String(await val("SELECT number FROM mr_pos WHERE id=?", poId));

  const ov: any = await TOOLS.overview.run(H.madar, {});
  assert.ok(ov.open_requests >= 1);
  assert.ok(ov.lpos_waiting_payment >= 1);

  const fr: any = await TOOLS.find_requests.run(H.madar, { text: "plywood", status: "open" });
  assert.equal(fr.requests[0].number, reqNo);
  assert.deepEqual(fr.requests[0].links, { page: `/requests/${reqId}`, pdf: `/api/pdf/request/${reqId}` });
  const byNumber: any = await TOOLS.find_requests.run(H.madar, { text: reqNo.slice(-4).replace(/^0+/, "") });
  assert.ok(byNumber.requests.some((r: any) => r.number === reqNo), "a bare number finds the request");

  const rd: any = await TOOLS.request_details.run(H.madar, { number: reqNo });
  assert.equal(rd.lines[0].item, "Plywood 18mm");
  assert.equal(rd.lpos[0].number, poNo);

  const fl: any = await TOOLS.find_lpos.run(H.madar, { unpaid: true });
  assert.equal(fl.lpos[0].number, poNo);
  assert.equal(fl.lpos[0].total_incl_vat_aed, 210); // 5 × 40 + 5% VAT
  const ld: any = await TOOLS.lpo_details.run(H.madar, { number: poNo });
  assert.equal(ld.supplier, "Al Noor Building Materials LLC");
  assert.equal(ld.payment, "not paid yet");
  assert.equal(ld.links.pdf, `/api/pdf/po/${poId}`);

  const st: any = await TOOLS.stock.run(H.madar, { item: "cement" });
  assert.ok(st.stock.some((s: any) => /Cement/.test(s.item) && s.balance > 0));
  const mv: any = await TOOLS.stock_movements.run(H.madar, { item: "cement" });
  assert.ok(mv.count >= 1);
  const sp: any = await TOOLS.suppliers.run(H.madar, { text: "al noor" });
  assert.equal(sp.suppliers[0].spent_aed, 210);
  assert.equal("bank_account" in sp.suppliers[0], false, "bank details are never given to the AI");
  const sg: any = await TOOLS.spending.run(H.madar, { group_by: "supplier" });
  assert.equal(sg.grand_total_aed, 210);
  for (const t of ["deliveries", "issues", "agent_activity"]) await TOOLS[t].run(H.madar, {});
  const ph: any = await TOOLS.price_history.run(H.madar, { item: "plywood" });
  assert.equal(ph.prices[0].unit_price_aed, 40);
  assert.equal(visualFrom("price_history", ph)!.rows[0].value, 40);
  const tools: any = await TOOLS.tools_issued.run(H.madar, { still_out: true });
  assert.equal(tools.count, 0);
  assert.equal(tools.tools_out_now_count, 0);
  assert.equal(((await TOOLS.tool_complaints.run(H.madar, { still_open: true })) as any).count, 0);
  const pp: any = await TOOLS.people_and_sites.run(H.madar, {});
  assert.ok(pp.users.length && pp.sites.length);
  assert.equal(/password|email/.test(JSON.stringify(pp)), false, "no sign-in details go to the AI");
  assert.deepEqual(docsFrom("request_details", rd).map((d) => d.kind), ["request", "po"]);
  assert.equal(visualFrom("overview", ov)!.rows.length, 6);
  assert.equal(visualFrom("spending", sg)!.rows[0].value, 210);

  const nope: any = await TOOLS.request_details.run(H.madar, { number: "MRF-NOPE-9999" });
  assert.match(nope.error, /No request matches/);
  // Another company's data never shows: the same search in an empty company finds nothing.
  const other = Number(await val("SELECT id FROM companies WHERE id<>? ORDER BY id LIMIT 1", H.madar));
  if (other) assert.equal(((await TOOLS.find_lpos.run(other, {})) as any).count, 0);
});

// A stand-in for Gemini: first asks for the find_lpos lookup, then answers with what it was given.
let seen: any[] = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const b = JSON.parse(body);
    seen.push(b);
    const lastParts = b.contents[b.contents.length - 1].parts;
    const result = lastParts.find((p: any) => p.functionResponse)?.functionResponse?.response?.result;
    const reply = b.tools ? (result
      ? { candidates: [{ content: { role: "model", parts: [{ text: `There is ${result.count} unpaid LPO: [${result.lpos[0].number}](${result.lpos[0].links.page}).` }] } }] }
      : { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "find_lpos", args: { unpaid: true } }, thoughtSignature: "sig-1" }] } }] })
      : { candidates: [{ content: { parts: [{ text: "OK" }] } }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
  });
});
after(() => server.close());

test("askAi: Gemini asks for a lookup, gets the result, and answers with the app's link; the key check reports OK", async () => {
  const { poId } = await sentPo();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as any).port;
  const env = { ...process.env };
  Object.assign(process.env, { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${port}`, MR_GEMINI: "1" });
  try {
    seen = [];
    const out = await askAi(H.madar, "Madar Alwadi", [{ role: "user", text: "Which LPOs are not paid?" }]);
    assert.equal(out.ok, true);
    if (out.ok) {
      assert.match(out.answer, new RegExp(`\\(/pos/${poId}\\)`));
      assert.deepEqual(out.used, ["find_lpos"]);
      assert.deepEqual(out.docs.map((d) => [d.kind, d.id, d.amount, d.view]), [["po", poId, 210, `/api/pdf/po/${poId}?view=1`]], "the LPO it names is shown as a document");
    }
    assert.equal(seen.length, 2);
    assert.equal(seen[1].contents[1].parts[0].thoughtSignature, "sig-1", "the model's turn is sent back unchanged");
    assert.ok(seen[0].tools[0].functionDeclarations.some((d: any) => d.name === "stock"));
    assert.match(seen[0].systemInstruction.parts[0].text, /outside world/);
    const s = await geminiStatus(true);
    assert.equal(s.state, "ok");
    assert.equal(JSON.stringify(s).includes("test-key"), false, "the key is never shown");
  } finally {
    for (const k of ["GEMINI_API_KEY", "GEMINI_BASE_URL", "MR_GEMINI"]) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  }
});

test("suppliers on the internet: a live Google search for the item only; a refused key says billing", async () => {
  const asked: any[] = []; let status = 200;
  const web = http.createServer((rq, res) => { let b = ""; rq.on("data", (c) => (b += c)); rq.on("end", () => { asked.push(JSON.parse(b)); res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(status === 200
    ? { candidates: [{ content: { parts: [{ text: "1. **Gulf Sand Trading**, Dubai: AED 75 per m³, 10% off above 20 m³." }] }, groundingMetadata: { groundingChunks: [{ web: { title: "gulfsand.ae", uri: "https://vertexaisearch.cloud.google.com/x" } }, { web: { title: "bad", uri: "javascript:1" } }], searchEntryPoint: { renderedContent: "<div>sand</div>" } } }] }
    : { error: { message: "billing" } })); }); });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", () => r()));
  const env = { ...process.env };
  Object.assign(process.env, { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${(web.address() as any).port}`, MR_GEMINI: "1" });
  try {
    const out = await uaeSuppliers("Black sand", "m³", 30);
    assert.match(out.answer!, /AED 75 per m³/);
    assert.deepEqual(out.sources, [{ title: "gulfsand.ae", url: "https://vertexaisearch.cloud.google.com/x" }]);
    assert.equal(out.suggestions, "<div>sand</div>");
    assert.deepEqual(asked[0].tools, [{ google_search: {} }]);
    const said = JSON.stringify(asked[0]);
    assert.match(said, /30 m³ of \\"Black sand\\"/);
    assert.equal(/Madar|JVC|MRF/i.test(said), false, "the company is not named to Google");
    status = 403;
    assert.equal((await uaeSuppliers("Black sand", "m³", 1)).billing, true);
    assert.equal((await uaeSuppliers("Cement", "bag", 1)).billing, true);
    assert.equal(asked.length, 2, "a refused key is not asked again straight away");
  } finally {
    web.close();
    for (const k of ["GEMINI_API_KEY", "GEMINI_BASE_URL", "MR_GEMINI"]) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  }
});

test("askAi without a key, and the status says so; questions are capped per person", async () => {
  const env = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const out = await askAi(H.madar, "Madar Alwadi", [{ role: "user", text: "hi" }]);
    assert.equal(out.ok, false);
    assert.equal((await geminiStatus(true)).state, "off");
  } finally { if (env !== undefined) process.env.GEMINI_API_KEY = env; }
  const t0 = 1_000_000;
  for (let i = 0; i < 60; i++) assert.equal(allowAsk(4242, t0 + i), true);
  assert.equal(allowAsk(4242, t0 + 61), false);
  assert.equal(allowAsk(4242, t0 + 3600_001 + 61), true);
});

test("AI Agents page tick: opens the page and lets the person see every request and LPO PDF", async () => {
  const { reqId } = await sentPo();
  const uid = (await mr.createUser(await H.test(), { name: "Office AI", email: "officeai@demo.local", password: "secret12", phone: "0501112233", pages: ["ai"] })).id!;
  const who = (await q.loadWho(uid, H.madar))!;
  assert.equal(q.canPage(who, "ai"), true);
  assert.equal(q.canSeeLpo(who), true);
  assert.equal(q.canSeeRequest(who, (await q.getRequest(reqId, H.madar))!), true);
  const plain = (await q.loadWho((await mr.createUser(await H.test(), { name: "No AI", email: "noai@demo.local", password: "secret12", phone: "0501112234", pages: ["stock"] })).id!, H.madar))!;
  assert.equal(q.canPage(plain, "ai"), false);
});

test("the wake word: near spellings of Madar Alwadi count, ordinary talk does not", () => {
  for (const [said, rest] of [["Madar Alwadi", ""], ["hello madar al wadi", ""], ["Hi Madar Alwadi, show today's LPOs", "show today's LPOs"], ["hi mother alwadi", ""], ["madara wadi what is waiting", "what is waiting"], ["OK Madhar Al Wadhi stop", "stop"]] as const)
    assert.equal(heardName(said), rest, said);
  for (const said of ["", "hello", "the material is already on site", "my mother called already", "more material for the wall", "make the model already", "Mohammed Ali will do it", "measure all the walls", "madam I will do it", "material ready"])
    assert.equal(heardName(said), null, said);
});
