// Browser test of the whole flow through the real UI, as each person, against a running server.
// Run: npm run test:ui   (starts its own production server on a throwaway MySQL database;
// server from MR_TEST_DATABASE_URL or .env.test.local, as for the unit tests)
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

const PORT = 3100;
// MR_UI_REAL_MAIL=1: email stays on (.env.local), so the approval email really goes to the Test Gmail (demo addresses are skipped).
const REAL_MAIL = process.env.MR_UI_REAL_MAIL === "1";
const BASE = `http://localhost:${PORT}`;
const PW = "test@1234";
const TEST = "shahariyaschatheri10@gmail.com";
const CHROME = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome"].find((p) => fs.existsSync(p));

const dubai = (days: number) => new Date(Date.now() + 4 * 3600e3 + days * 86400e3).toISOString().slice(0, 10);
let passed = 0;
const pageErrors: string[] = [];

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (e: any) {
    console.error(`  \u2717 ${name}\n    ${e?.stack || e}`);
    throw e;
  }
}

const serverUrl = process.env.MR_TEST_DATABASE_URL ||
  (fs.readFileSync(path.join(process.cwd(), ".env.test.local"), "utf8").split(/\r?\n/).find((l) => l.startsWith("MR_TEST_DATABASE_URL=")) || "").slice("MR_TEST_DATABASE_URL=".length).trim();
const dbServer = new URL(serverUrl);
const DB = { DB_HOST: dbServer.hostname, DB_PORT: dbServer.port || "3306", DB_USER: decodeURIComponent(dbServer.username), DB_PASSWORD: decodeURIComponent(dbServer.password), DB_NAME: `mr_t_ui_${process.pid}` };
async function adminQuery(sql: string) {
  const mysql = (await import("mysql2/promise")).default;
  const c = await mysql.createConnection({ host: DB.DB_HOST, port: Number(DB.DB_PORT), user: DB.DB_USER, password: DB.DB_PASSWORD });
  try { await c.query(sql); } finally { await c.end(); }
}

async function startServer(): Promise<ChildProcess> {
  const dir = process.env.MR_UI_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "mr-ui-"));
  await adminQuery(`DROP DATABASE IF EXISTS \`${DB.DB_NAME}\``);
  await adminQuery(`CREATE DATABASE \`${DB.DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);
  const child = spawn(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT)], {
    env: { ...process.env, ...DB, DATABASE_URL: "", MR_IMPORT_SQLITE: "0", MR_DATA_DIR: dir, APP_URL: BASE, MR_MAIL_TEST_TO: "", MR_AUTOMATION: "0", ...(REAL_MAIL ? {} : { SMTP_HOST: "" }) }, stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (d) => process.stderr.write(`[server] ${d}`));
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/login`)).ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Server did not start");
}

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`${email}: ${e.message}`));
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(home|requests|accounts)/);
  return page;
}

const flash = (p: Page) => p.locator('[role="status"], [role="alert"]').first().innerText();

async function main() {
  assert.ok(CHROME, "Chrome or Edge is needed");
  const server = await startServer();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    let reqUrl = "";
    let poUrl = "";
    let number = "";

    console.log("\nSign in");
    await step("wrong password is refused; Test signs in", async () => {
      const p = await (await browser.newContext()).newPage();
      await p.goto(`${BASE}/requests`);
      await p.waitForURL(/\/login/);
      await p.getByLabel("Email").fill(TEST);
      await p.getByLabel("Password", { exact: true }).fill("wrong");
      await p.getByRole("button", { name: "Sign in" }).click();
      await p.getByText("Wrong email or password.").waitFor();
      const t = await as(browser, TEST);
      await t.getByText("Test · Owner/Admin").waitFor();
      await t.context().close();
      await p.context().close();
    });

    console.log("\nRequester raises an MRF");
    const eng = await as(browser, "engineer@demo.local");
    await step("engineer fills the MRF (2 lines, one with expiry) and submits", async () => {
      await eng.goto(`${BASE}/requests/new?manual=1`);
      await eng.getByLabel("Required by (date and time) *").fill(`${dubai(3)}T09:30`);
      // "Your role" comes from the account (Users page), not typed.
      await eng.getByLabel("Delivery location").fill("Gate 2");
      await eng.getByLabel("Vehicle type").fill("3-ton truck");
      await eng.getByLabel("Access checked?").selectOption("yes");
      await eng.locator("#d0").fill("Cement OPC 50kg");
      await eng.getByText(/Already in stock: Cement OPC 50kg, 120 bag free at JVC Store/).waitFor(); // live stock check
      await eng.locator("#u0").selectOption("bag");
      await eng.locator("#q0").fill("30");
      await eng.locator("#lu0").fill("GF slab");
      await eng.locator("#pu0").fill("Slab casting");
      await eng.getByRole("button", { name: "+ Add line" }).click();
      await eng.locator("#d1").fill("Bitumen primer");
      await eng.locator("#u1").selectOption("pail");
      await eng.locator("#q1").fill("6");
      await eng.getByLabel("Has expiry?").nth(1).check();
      await eng.locator("#sl1").fill("12 months");
      await eng.getByRole("button", { name: "Save & submit for stock check" }).click();
      await eng.waitForURL(/\/requests\/\d+\?ok=/);
      const msg = await flash(eng);
      number = /MRF-JVC-\d{4}-\d{4}/.exec(msg)![0];
      assert.match(msg, REAL_MAIL ? /Emailed/ : /Email is off|No check-stock email sent|saved in the Outbox/);
      reqUrl = eng.url().split("?")[0];
      await eng.getByText("Pending approval").first().waitFor();
    });
    await step("requester cannot approve their own request (no approval form)", async () => {
      assert.equal(await eng.getByRole("button", { name: "Save decisions" }).count(), 0);
      await eng.getByText("Waiting for the request approver").waitFor();
    });

    console.log("\nApprover (Test) decides");
    const test = await as(browser, TEST);
    await step("Test sees it in the Approval Queue, approves 25 of 30 cement and all primer", async () => {
      await test.goto(`${BASE}/approvals`);
      await test.getByText(number).waitFor();
      await test.getByLabel("Approved quantity for line 1").fill("25");
      await test.getByRole("button", { name: "Save decisions" }).click();
      await test.waitForURL(/ok=/);
      assert.match(await flash(test), /2 line\(s\) decided/);
    });
    await step("history shows “approved 25 of 30”", async () => {
      await test.goto(reqUrl);
      await test.getByText(/approved 25 of 30/).waitFor();
    });

    console.log("\nStore keeper checks stock");
    const store = await as(browser, "store@demo.local");
    await step("store keeper sees the request and does the stock check (cement in stock, primer to buy)", async () => {
      await store.goto(reqUrl);
      const forms = store.locator("#stock-check form");
      assert.equal(await forms.count(), 2);
      await forms.nth(0).getByRole("button", { name: "Save" }).click();
      await store.waitForURL(/ok=/);
      assert.match(await flash(store), /In Stock – ready to issue/);
      const f2 = store.locator("#stock-check form").first();
      await f2.getByLabel("Result").selectOption("buy");
      await f2.getByRole("button", { name: "Save" }).click();
      await store.waitForURL(/ok=Not/);
      assert.match(await flash(store), /to buy/);
    });

    console.log("\nCoordinator raises the PO");
    const coord = await as(browser, "coordinator@demo.local");
    await step("coordinator raises an LPO for the primer line", async () => {
      await coord.goto(`${BASE}/pos`);
      await coord.getByRole("link", { name: /JVC School Project: 1 line\(s\)/ }).click();
      await coord.waitForURL(/\/pos\/new\?site=/);
      await coord.getByLabel("Add Bitumen primer").check();
      await coord.getByLabel("Unit price").fill("28");
      await coord.getByRole("combobox", { name: "Supplier" }).fill("Al Noor");
      await coord.getByRole("option", { name: /Al Noor/ }).first().click();
      await coord.getByTestId("supplier-picked").getByText(/Al Noor/).waitFor();
      await coord.getByLabel("Payment terms").fill("30 days");
      await coord.getByRole("button", { name: "Raise PO for purchase approval" }).click();
      await coord.waitForURL(/\/pos\/\d+\?ok=/);
      poUrl = coord.url().split("?")[0];
      assert.match(await flash(coord), /LPO-\d{4}-\d{4} raised/);
      await coord.getByText("Waiting for purchase approval").first().waitFor();
      await coord.getByText("NOT APPROVED").waitFor();
      assert.equal(await coord.getByRole("button", { name: "Approve purchase" }).count(), 0, "coordinator cannot approve purchases");
    });

    console.log("\nPurchase approver approves by one-click email link");
    let link = "";
    await step("the PO email in the Outbox carries the purchase approver's own approve link", async () => {
      await test.goto(`${BASE}/outbox`);
      await test.getByRole("link", { name: /Purchase approval needed/ }).first().click();
      await test.waitForURL(/outbox\?id=/);
      const html = (await test.locator("iframe").getAttribute("srcdoc"))!;
      assert.match(html, /purchase@demo\.local|Purchase Approver/);
      link = /href="([^"]*\/email\/po\?t=[^"&]+)&amp;a=approve"/.exec(html)![1];
    });
    await step("link works without signing in, acts as the purchase approver, and only once", async () => {
      // Two screens stay open on this PO: one idle, one with a half-filled form.
      await coord.goto(poUrl);
      await coord.getByText("Waiting for purchase approval").first().waitFor();
      await coord.evaluate(() => { (window as any).__notReloaded = true; });
      const busy = await coord.context().newPage();
      await busy.goto(`${BASE}/requests/new?manual=1`);
      const box = busy.locator("main form input[type=text]:visible, main form input:not([type]):visible, main form textarea:visible").first();
      await box.fill("half typed");
      const anon = await (await browser.newContext()).newPage();
      await anon.goto(`${link}&a=approve`);
      await anon.getByText("Acting as").waitFor();
      await anon.getByText("Purchase Approver (demo)").waitFor();
      await anon.getByRole("button", { name: "Approve purchase" }).click();
      await anon.getByText(/Purchase approved/).first().waitFor();
      await coord.getByRole("button", { name: "Mark sent to supplier" }).waitFor({ timeout: 12000 });
      assert.equal(await coord.evaluate(() => (window as any).__notReloaded), true, "the open PO page updated itself without a reload");
      await busy.getByText("Something changed while you were typing").waitFor({ timeout: 12000 });
      assert.equal(await box.inputValue(), "half typed", "a half-filled form is left alone");
      await busy.close();
      await anon.goto(`${link}&a=approve`);
      await anon.getByText(/already used/).waitFor();
      await anon.context().close();
    });

    console.log("\nSend, receive, pay");
    let poNumber = "";
    await step("coordinator marks it sent and confirmed; signature area now approved (no watermark)", async () => {
      await coord.goto(poUrl);
      assert.equal(await coord.getByText("NOT APPROVED").count(), 0);
      await coord.getByRole("button", { name: "Mark sent to supplier" }).click();
      await coord.waitForURL(/ok=/);
      await coord.getByRole("button", { name: "Supplier confirmed" }).click();
      await coord.waitForURL(/ok=.*Confirmed/);
    });
    await step("store keeper receives from the Receiving screen with a GRN (shelf-life item needs a date)", async () => {
      await store.goto(`${BASE}/receiving`);
      await store.getByRole("heading", { name: "Waiting to be received" }).waitFor();
      // Truck at the gate: the LPO number from the delivery note shows what is still expected
      poNumber = (await store.locator('main table a[href^="/pos/"]').first().innerText()).trim();
      await store.getByLabel("LPO number or supplier").fill(poNumber.split("-").pop()!);
      await store.getByRole("button", { name: "Check" }).click();
      await store.getByText("Expected. Still to come on this LPO:").waitFor();
      await store.getByRole("link", { name: "Receive this delivery" }).click();
      await store.waitForURL(/\/pos\/\d+\/receive/);
      // The count starts empty; the note below says part delivery / too many / whole order while typing
      const count = store.locator('input[name^="qty_"]').first();
      assert.equal(await count.inputValue(), "", "the count is not pre-filled with the order");
      const rest = Number(await count.getAttribute("data-rest"));
      const note = store.getByTestId("receive-check");
      await note.getByText(/Count the goods/).waitFor();
      await count.fill(String(rest / 2));
      await note.getByText(/This is a PART delivery/).waitFor();
      await count.fill(String(rest + 5));
      await note.getByText(/More than this LPO still expects/).waitFor();
      await count.fill(String(rest));
      await note.getByText(/Whole order/).waitFor();
      await store.getByLabel(/Exact unit, area or location where the goods were placed/).fill("Store room B");
      await store.getByLabel("Delivery note reference").fill("DN-5512");
      await store.getByRole("button", { name: "Save GRN" }).click();
      await store.waitForURL(/err=/);
      assert.match(await flash(store), /batch\/manufacture date or an expiry date/);
      await store.getByLabel(/Exact unit, area or location where the goods were placed/).fill("Store room B");
      await store.locator('input[name^="qty_"]').first().fill(String(Number(await store.locator('input[name^="qty_"]').first().getAttribute("data-rest"))));
      await store.getByLabel("Expiry date").fill(dubai(365));
      await store.getByLabel("Rejected").fill("1");
      await store.getByLabel("Reject reason").fill("Damaged");
      await store.getByRole("button", { name: "Save GRN" }).click();
      await store.waitForURL(/\/pos\/\d+\?ok=/);
      assert.match(await flash(store), /GRN-\d{4}-\d{4} saved\. PO is now Fully Delivered/);
    });
    await step("Receiving screen: the PO left the waiting list; the damaged pail is flagged in the goods-received log", async () => {
      await store.goto(`${BASE}/receiving`);
      await store.getByText("Nothing on its way").waitFor();
      await store.goto(`${BASE}/receiving?gate=${encodeURIComponent(poNumber)}`);
      await store.getByText(/Already fully received/).waitFor();
      await store.goto(`${BASE}/receiving?gate=Nobody%20Trading`);
      await store.getByText(/This truck is not expected/).waitFor();
      await store.goto(`${BASE}/receiving`);
      await store.getByText("1 pail: Damaged").waitFor();
      await store.goto(`${BASE}/receiving?show=rejected`);
      await store.getByRole("heading", { name: "Rejected and damaged goods" }).waitFor();
      await store.getByText("Store room B").first().waitFor();
    });
    await step("accounts logs the payment", async () => {
      const acc = await as(browser, "accounts@demo.local");
      await acc.goto(poUrl);
      await acc.getByLabel("Payment reference *").fill("TT-20261218-01");
      await acc.getByRole("button", { name: "Log payment" }).click();
      await acc.waitForURL(/ok=Payment/);
      await acc.context().close();
    });

    console.log("\nIssue and close");
    await step("store keeper issues both lines on one GIN, with the receiver's signature; the GIN prints in the form layout", async () => {
      await store.goto(reqUrl);
      await store.getByLabel(/Exact unit, area or location it goes to/).fill("Level 1, grid A1");
      await store.getByLabel("Department / trade").fill("Civil");
      await store.getByLabel("Specification / brand").first().fill("OPC 42.5N");
      const pad = store.getByRole("img", { name: "Received by — signature" }).or(store.getByLabel("Received by — signature"));
      await pad.first().scrollIntoViewIfNeeded();
      const box = (await pad.first().boundingBox())!;
      await store.mouse.move(box.x + 20, box.y + 40); await store.mouse.down();
      await store.mouse.move(box.x + 120, box.y + 70, { steps: 5 }); await store.mouse.move(box.x + 200, box.y + 30, { steps: 5 }); await store.mouse.up();
      await store.getByText("Signed.").waitFor();
      // No GPS: the place is the typed location only.
      assert.equal(await store.getByTestId("gps").count(), 0, "no GPS box on the issue form");
      await store.getByRole("button", { name: "Issue and create GIN" }).click();
      await store.waitForURL(/ok=Issued/);
      assert.match(await flash(store), /GIN-JVC-\d{4}-0001 created/);
      await store.getByText("Issued – ready to close").first().waitFor();
      await store.getByRole("cell", { name: /GIN-JVC-\d{4}-0001/ }).waitFor();
      await store.getByRole("cell", { name: "Full issue" }).waitFor();
      const gin = await store.context().newPage();
      await gin.goto(`${BASE}${await store.getByRole("row", { name: /GIN-JVC-/ }).getByRole("link", { name: "Print" }).getAttribute("href")}`);
      await gin.getByText("GOODS ISSUE NOTE (GIN)").waitFor();
      await gin.getByText("OPC 42.5N").waitFor();
      await gin.getByText("Level 1, grid A1", { exact: false }).first().waitFor();
      assert.equal(await gin.locator('img[alt^="Signature of"]').count(), 1, "receiver's signature is on the GIN");
      const pdf = await gin.request.get(`${BASE}/api/pdf/gin/${(await gin.url()).split("/").pop()}`);
      assert.equal(pdf.headers()["content-type"], "application/pdf");
      await gin.close();
    });
    await step("close request through the in-app confirm dialog → Closed", async () => {
      await store.getByRole("button", { name: "Close request" }).click();
      const dlg = store.getByRole("alertdialog");
      await dlg.waitFor();
      await dlg.getByRole("button", { name: "Close request" }).click();
      await store.waitForURL(/ok=.*closed/);
      await store.locator("h1").getByText("Closed").waitFor();
    });

    console.log("\nPrint, reports, stock, settings");
    await step("MRF print shows the approval table filled from history", async () => {
      await test.goto(reqUrl.replace("/requests/", "/print/request/"));
      await test.getByText("Material Request Form (MRF) — JVC School Project").first().waitFor();
      await test.getByRole("cell", { name: "Store Keeper (demo)" }).waitFor();
    });
    await step("MRF and LPO download as PDF", async () => {
      for (const u of [reqUrl.replace("/requests/", "/api/pdf/request/"), poUrl.replace("/pos/", "/api/pdf/po/")]) {
        const r = await test.request.get(u);
        assert.equal(r.status(), 200, u);
        assert.equal(r.headers()["content-type"], "application/pdf");
        assert.equal((await r.body()).subarray(0, 5).toString(), "%PDF-");
      }
    });
    await step("LPO print shows totals with VAT and the amount in words", async () => {
      await test.goto(poUrl.replace("/pos/", "/print/po/"));
      await test.getByText("LOCAL PURCHASE ORDER").waitFor();
      await test.getByText("One Hundred Seventy Six dirhams and Forty fils only").waitFor();
    });
    await step("stock shows the ledger: cement 120 − 25 = 95, primer 6 in, 6 out", async () => {
      await store.goto(`${BASE}/stock`);
      const row = store.locator("tr", { hasText: "Cement OPC 50kg" }).first();
      await row.getByText("95").first().waitFor();
      await store.getByRole("cell", { name: "-6 pail" }).waitFor();
    });
    await step("store keeper edits a stock number in the table: 95 → 90, saved as an adjustment", async () => {
      const row = store.locator("tr", { hasText: "Cement OPC 50kg" }).first();
      await row.getByRole("button", { name: /^95 bag: edit Cement OPC 50kg at / }).click();
      const pop = store.getByRole("dialog");
      await pop.getByLabel(/Quantity in store/).fill("90");
      await pop.getByLabel("Reason").fill("Monthly count");
      await pop.getByRole("button", { name: "Save" }).click();
      await store.waitForURL(/[?&](ok|err)=/);
      assert.match(await flash(store), /Cement OPC 50kg -5 bag/);
      await row.getByRole("button", { name: /\(now 90 / }).waitFor();
      await store.getByRole("cell", { name: /Counted 90 \(was 95\) — Monthly count/ }).waitFor();
    });
    await step("stock: tools & equipment have their own tab; a new tool lands there", async () => {
      await store.goto(`${BASE}/stock`);
      await store.locator("tr", { hasText: "Cement OPC 50kg" }).first().waitFor();
      assert.equal(await store.locator("tr", { hasText: "Concrete vibrator" }).count(), 0, "tools are not on the Materials tab");
      await store.getByRole("link", { name: /Tools & equipment/ }).click();
      await store.waitForURL(/tab=tools/);
      await store.locator("tr", { hasText: "Concrete vibrator" }).first().waitFor();
      assert.equal(await store.locator("tr", { hasText: "Cement OPC 50kg" }).count(), 0, "materials are not on the Tools tab");
      await store.getByText("Tools out now").waitFor();
      await store.getByLabel("Name").fill("Laser level");
      await store.getByRole("button", { name: "Add tool" }).click();
      await store.waitForURL(/tab=tools.*ok=/);
      await store.locator("tr", { hasText: "Laser level" }).first().waitFor();
    });
    await step("coordinator raises a PO with no request: types an item and picks a stock item", async () => {
      await coord.goto(`${BASE}/pos/new`);
      await coord.getByText("Nothing at this site is waiting to be bought").waitFor();
      await coord.getByLabel("Item *").first().fill("Safety gloves");
      await coord.getByLabel("Unit *").first().selectOption("pair");
      await coord.getByLabel("Qty *").first().fill("10");
      await coord.getByLabel("Unit price (AED) *").first().fill("5");
      await coord.getByRole("button", { name: "Add item" }).click();
      await coord.getByLabel("Item *").nth(1).fill("Cement OPC 50kg");
      await coord.getByText("Stock item", { exact: true }).waitFor();
      await coord.getByLabel("Qty *").nth(1).fill("4");
      await coord.getByLabel("Unit price (AED) *").nth(1).fill("20");
      await coord.getByText("AED 136.50").waitFor(); // (50 + 80) + 5% VAT
      await coord.getByRole("combobox", { name: "Supplier" }).fill("Al Noor");
      await coord.getByRole("option", { name: /Al Noor/ }).first().click();
      await coord.getByTestId("supplier-picked").getByText(/Al Noor/).waitFor();
      await coord.getByRole("button", { name: "Raise PO for purchase approval" }).click();
      await coord.waitForURL(/\/pos\/\d+\?ok=/);
      assert.match(await flash(coord), /LPO-\d{4}-\d{4} raised/);
      await coord.getByText(/2 lines bought directly/).waitFor();
      assert.equal(await coord.getByText("Direct purchase", { exact: true }).count(), 2);
    });
    await step("coordinator saves a PO as a draft (nobody emailed), then submits it for purchase approval", async () => {
      await coord.goto(`${BASE}/pos/new`);
      await coord.getByLabel("Item *").first().fill("Hard hats");
      await coord.getByLabel("Unit *").first().selectOption("pcs");
      await coord.getByLabel("Qty *").first().fill("5");
      await coord.getByLabel("Unit price (AED) *").first().fill("15");
      await coord.getByRole("combobox", { name: "Supplier" }).fill("Al Noor");
      await coord.getByRole("option", { name: /Al Noor/ }).first().click();
      await coord.getByTestId("supplier-picked").getByText(/Al Noor/).waitFor();
      await coord.getByRole("button", { name: "Save as draft" }).click();
      await coord.waitForURL(/\/pos\/\d+\?ok=/);
      assert.match(await flash(coord), /saved as a draft\. Nobody is emailed/);
      await coord.getByText("This PO is a").waitFor();
      await coord.getByRole("button", { name: "Submit for purchase approval" }).click();
      await coord.getByText(/LPO-\d{4}-\d{4} submitted for purchase approval/).waitFor();
      assert.equal(await coord.getByText("This PO is a").count(), 0);
      await coord.goto(`${BASE}/pos`);
      await coord.getByRole("cell", { name: "Direct" }).first().waitFor();
    });
    await step("suppliers: list with last quote and delivery, supplier page with price history; add a supplier", async () => {
      await coord.goto(`${BASE}/suppliers`);
      const row = coord.locator("tr", { hasText: "Al Noor Building Materials LLC" }).first();
      await row.waitFor();
      await coord.getByRole("link", { name: "Al Noor Building Materials LLC" }).first().click();
      await coord.waitForURL(/\/suppliers\/\d+/);
      await coord.getByRole("heading", { name: "Price history" }).waitFor();
      await coord.getByRole("cell", { name: "Bitumen primer" }).first().waitFor();
      await coord.goto(`${BASE}/suppliers`);
      await coord.locator("#sup_name").fill("Dubai Tools Trading");
      await coord.locator("#sup_trade_licence").fill("TL-778");
      await coord.locator("#sup_categories").fill("Power tools, generators");
      await coord.getByRole("button", { name: "Add supplier" }).click();
      await coord.waitForURL(/\/suppliers\/\d+\?ok=/);
      assert.match(await flash(coord), /Dubai Tools Trading added/);
      await coord.getByText("TL-778").waitFor();
    });
    await step("“My requests” shows only the requests I raised", async () => {
      await test.goto(`${BASE}/requests?mine=1`);
      await test.getByRole("heading", { name: "My Requests" }).waitFor();
      await eng.goto(`${BASE}/requests`);
      await eng.getByRole("heading", { name: "My Requests" }).waitFor();
      await eng.getByRole("link", { name: number }).first().waitFor();
    });
    await step("latest activity filters by period and dates, and keeps the report filter", async () => {
      await test.goto(`${BASE}/reports?status=closed`);
      const tabs = test.getByRole("navigation", { name: "Activity period" });
      await tabs.getByRole("link", { name: "Today" }).click();
      await test.waitForURL(/status=closed&act=today/);
      await test.getByRole("heading", { name: "Latest activity" }).waitFor();
      await test.getByRole("cell", { name: "Goods Issue Note" }).first().waitFor();
      await test.getByLabel("From date").fill("2020-01-01");
      await test.getByLabel("To date").fill("2020-01-31");
      await test.getByRole("button", { name: "Show dates" }).click();
      await test.getByText("No activity in this period.").waitFor();
      assert.match(test.url(), /status=closed/);
      await tabs.getByRole("link", { name: "All" }).click();
      await test.getByText(/all history/).waitFor();
      assert.equal(await test.getByLabel("From date").inputValue(), "");
    });
    await step("request form offers materials or tools by type, and both on Material + Tools", async () => {
      await eng.goto(`${BASE}/requests/new?manual=1`);
      const offered = async (i: number) => {
        const box = eng.locator(`#d${i}`).locator("xpath=../..");
        await box.getByRole("button", { name: "Show the list" }).click();
        const names = await box.getByRole("option").allInnerTexts();
        await box.getByRole("button", { name: "Hide the list" }).click();
        return names;
      };
      const mat = await offered(0);
      assert.ok(mat.includes("Cement OPC 50kg") && !mat.includes("Concrete vibrator"), "material: no tools");
      await eng.getByLabel("Type *").selectOption("tool");
      const tools = await offered(0);
      assert.ok(tools.includes("Concrete vibrator") && !tools.includes("Cement OPC 50kg"), "tool: no materials");
      await eng.getByLabel("Type *").selectOption("material");
      await eng.locator("#d0").fill("Concrete vibrator");
      await eng.getByText("Concrete vibrator is a tool, not a material.").waitFor();
      await eng.getByRole("button", { name: "Change this request to Material + Tools" }).click();
      assert.equal(await eng.getByLabel("Type *").inputValue(), "mixed");
      assert.equal(await eng.getByRole("radiogroup", { name: "Line 1 is a" }).getByRole("radio", { name: "Tool" }).getAttribute("aria-checked"), "true");
      await eng.locator("#q0").fill("1");
      await eng.getByRole("button", { name: "+ Add line" }).click();
      assert.ok(!(await offered(1)).includes("Concrete vibrator"));
      await eng.getByRole("radiogroup", { name: "Line 2 is a" }).getByRole("radio", { name: "Tool" }).click();
      assert.ok((await offered(1)).includes("Concrete vibrator"), "the line's own switch changes its list");
      await eng.locator("#d1").fill("Cement OPC 50kg"); // a known material switches itself back
      assert.ok((await offered(1)).includes("Cement OPC 50kg"));
      await eng.locator("#u1").selectOption("bag"); await eng.locator("#q1").fill("2");
      await eng.getByLabel("Required by (date and time) *").fill(`${dubai(3)}T09:30`);
      await eng.getByRole("button", { name: "Save draft" }).click();
      await eng.waitForURL(/\/requests\/\d+\?ok=/);
      await eng.getByText(/Material \+ Tools/).first().waitFor();
      await eng.getByRole("link", { name: "Edit draft" }).click();
      await eng.getByRole("radiogroup", { name: "Line 1 is a" }).getByRole("radio", { name: "Tool", checked: true }).waitFor();
      await eng.getByRole("radiogroup", { name: "Line 2 is a" }).getByRole("radio", { name: "Material", checked: true }).waitFor();
    });
    await step("phone (360px): every page fits, nothing scrolls sideways, everything tappable is finger-size", async () => {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, storageState: await test.context().storageState() });
      await ctx.addInitScript("window.__name = (f) => f"); // tsx wraps named functions with this helper
      const p = await ctx.newPage();
      p.on("pageerror", (e) => pageErrors.push(`phone: ${e.message}`));
      await p.goto(`${BASE}/suppliers`);
      const supplier = await p.locator('main a[href^="/suppliers/"]').first().getAttribute("href");
      const paths = ["/requests", "/home", "/requests/new", "/requests/new?manual=1", new URL(reqUrl).pathname, "/approvals", "/pos", "/pos/new", new URL(poUrl).pathname, "/receiving", "/suppliers", supplier!, "/stock", "/stock?tab=tools", "/reports", "/settings", "/users", "/outbox"];
      const problems: string[] = [];
      const measure = (where: string) => p.evaluate((where) => {
        const out: string[] = [];
        const vw = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth > vw + 1) out.push(`${where}: the page scrolls sideways (${document.documentElement.scrollWidth}px)`);
        const name = (el: Element) => `<${el.tagName.toLowerCase()}> "${(el.getAttribute("aria-label") || el.textContent || (el as HTMLInputElement).name || "").trim().slice(0, 40)}"`;
        const scroller = (el: Element | null): boolean => !!el && el !== document.body && ((/auto|scroll/.test(getComputedStyle(el).overflowX) && (el.matches("[role=group],[role=tablist],.mr-scroll"))) || scroller(el.parentElement));
        for (const el of document.querySelectorAll("main *, .tabbar *")) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden" || el.closest(".sr-only,datalist,option,svg")) continue;
          if ((r.right > vw + 1 || r.left < -1) && !scroller(el)) out.push(`${where}: ${name(el)} is cut off (${Math.round(r.left)}–${Math.round(r.right)})`);
          const control = el.matches("nav a, button, select, summary, .btn, .input, [role=radio], [role=tab]");
          if (control && !el.matches("[aria-hidden], p button") && r.height < 39.5) out.push(`${where}: ${name(el)} is only ${Math.round(r.height)}px high`);
        }
        return [...new Set(out)].slice(0, 12);
      }, where);
      for (const path of paths) {
        await p.goto(BASE + path);
        await p.waitForTimeout(250);
        problems.push(...await measure(path));
        if (process.env.MR_SHOTS) await p.screenshot({ path: `${process.env.MR_SHOTS}/m${path.replace(/[^a-z0-9]+/gi, "_")}.png`, fullPage: true });
        if (path === "/settings") for (const tab of await p.getByRole("tab").all()) {
          await tab.click();
          problems.push(...await measure(`${path} › ${await tab.innerText()}`));
          if (process.env.MR_SHOTS) await p.screenshot({ path: `${process.env.MR_SHOTS}/m_settings_${(await tab.innerText()).replace(/\W+/g, "")}.png`, fullPage: true });
        }
      }
      // Picking items by tap (the browser's own suggestion box does not work on many phones)
      await p.goto(`${BASE}/requests/new?manual=1`);
      const item = p.locator("#d0").locator("xpath=../..");
      await p.locator("#d0").tap();
      await item.getByRole("option", { name: "Cement OPC 50kg" }).waitFor();
      await p.waitForTimeout(800); // the box moves to the top
      const at = await item.evaluate((el) => ({ top: el.getBoundingClientRect().top, list: el.querySelector("[role=listbox]")!.getBoundingClientRect().bottom, row: el.querySelector("[role=option]")!.getBoundingClientRect().height }));
      assert.ok(at.top > 40 && at.list < 440 && at.row >= 44, `the list is in view above the keyboard, with finger-size rows: ${JSON.stringify(at)}`);
      problems.push(...await measure("item list open"));
      if (process.env.MR_SHOTS) await p.screenshot({ path: `${process.env.MR_SHOTS}/item_list.png` });
      await p.locator("#d0").pressSequentially("cem");
      await item.getByRole("option", { name: "Cement OPC 50kg" }).tap();
      assert.equal(await p.locator("#d0").inputValue(), "Cement OPC 50kg");
      assert.equal(await item.getByRole("listbox").count(), 0, "picking closes the list");
      await item.getByRole("button", { name: "Show the list" }).tap();
      assert.ok(await item.getByRole("option").count() > 1, "the arrow shows the whole list again, not only the picked item");
      await p.getByRole("button", { name: "+ Add line" }).tap(); // the first tap outside must count, though the list closes
      await p.locator("#d1").waitFor();
      assert.equal(await item.getByRole("listbox").count(), 0);
      await p.goto(`${BASE}/pos/new`);
      await p.getByRole("button", { name: "Add item" }).tap();
      const buy = p.locator("#d_desc_0").locator("xpath=../..");
      await buy.getByRole("button", { name: "Show the list" }).tap();
      await buy.getByRole("option", { name: "Cement OPC 50kg" }).tap();
      await p.getByText("Stock item", { exact: true }).waitFor();
      // A whole job on the phone: the engineer's Material + Tools draft, from submit to closed, then a delivery
      const look = async (where: string) => {
        await p.waitForTimeout(200);
        problems.push(...await measure(where));
        if (process.env.MR_SHOTS) await p.screenshot({ path: `${process.env.MR_SHOTS}/job_${where.replace(/[^a-z0-9]+/gi, "_")}.png`, fullPage: true });
      };
      await p.goto(`${BASE}/requests`);
      await p.getByRole("link", { name: /^Draft #/ }).first().tap();
      await p.getByRole("button", { name: "Submit for approval" }).tap();
      await p.getByText(/Submitted as MRF/).waitFor();
      const job = new URL(p.url()).pathname;
      await look("request to approve");
      await p.goto(`${BASE}/approvals`);
      await look("approvals with work");
      await p.getByRole("button", { name: "Save decisions" }).first().tap();
      await p.getByText(/2 line\(s\) decided/).waitFor();
      await p.goto(BASE + job);
      await look("stock check");
      for (let left = 2; left > 0; left--) {
        await p.locator("#stock-check").getByRole("button", { name: "Save", exact: true }).first().tap();
        await p.waitForFunction((n) => document.querySelectorAll("#stock-check form").length === n, left - 1);
      }
      await p.locator("#gin_location").fill("Level 2");
      await look("issue");
      await p.getByRole("button", { name: "Issue and create GIN" }).tap();
      await p.getByRole("heading", { name: "Tool returns" }).waitFor({ timeout: 45000 });
      await look("tool out");
      await p.getByLabel("Condition it came back in *").fill("Good");
      await p.getByRole("button", { name: "Log return" }).tap();
      await p.getByText(/Tool returned/).first().waitFor();
      await p.getByRole("button", { name: "Close request" }).tap();
      await look("confirm box");
      await p.getByRole("alertdialog").getByRole("button", { name: "Close request" }).tap();
      await p.getByText("Closed", { exact: true }).first().waitFor();
      // The purchase approver approves on a phone; the goods are received on a phone
      const buyer = await as(browser, "purchase@demo.local");
      await buyer.setViewportSize({ width: 360, height: 740 });
      await buyer.goto(`${BASE}/approvals`);
      const poLink = await buyer.locator('main a[href^="/pos/"]').first().getAttribute("href");
      if (process.env.MR_SHOTS) await buyer.screenshot({ path: `${process.env.MR_SHOTS}/job_po_approval.png`, fullPage: true });
      await buyer.getByRole("button", { name: "Approve purchase" }).first().click();
      await buyer.getByText(/approved/i).first().waitFor();
      await buyer.context().close();
      await p.goto(`${BASE}${poLink}/receive`);
      await look("receive");
      const why = p.getByLabel("Reject reason").first().locator("xpath=../..");
      await why.getByRole("button", { name: "Show the list" }).tap();
      const reason = await why.getByRole("option").first().innerText();
      await p.waitForTimeout(800);
      const whyTop = await why.evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(whyTop > 62 && whyTop < 400, `the reason box is in view below the top bar: ${whyTop}`);
      if (process.env.MR_SHOTS) await p.screenshot({ path: `${process.env.MR_SHOTS}/reasons_view.png` });
      await look("reject reasons open");
      await why.getByRole("option").first().tap();
      assert.equal(await p.getByLabel("Reject reason").first().inputValue(), reason);
      await p.getByLabel(/Exact unit, area or location/).fill("Store room A");
      for (const box of await p.locator('input[name^="qty_"]').all()) await box.fill(String(await box.getAttribute("data-rest")));
      await p.getByRole("button", { name: "Save GRN" }).tap();
      await p.getByText(/GRN-\d{4}-\d{4} saved/).waitFor({ timeout: 45000 });
      await p.goto(`${BASE}/outbox`);
      await p.locator('main a[href^="/outbox?id="]').first().tap();
      await p.getByRole("link", { name: "← All emails" }).waitFor();
      await look("one email");
      assert.deepEqual(problems, []);
      // Getting around with the thumb bar
      const bar = p.getByRole("navigation", { name: "Quick menu" });
      await p.goto(`${BASE}/requests`);
      await bar.getByRole("link", { name: "New request" }).tap();
      await p.waitForURL(/requests\/new/);
      await p.getByRole("button", { name: "Save & submit for stock check" }).waitFor();
      const save = await p.getByRole("button", { name: "Save & submit for stock check" }).boundingBox();
      assert.ok(save!.y + save!.height <= 740 - 59, "the submit button stays on screen, above the bar");
      await bar.getByRole("button", { name: "More pages" }).tap();
      await p.getByRole("dialog").getByRole("link", { name: "Stock", exact: true }).tap();
      await p.waitForURL(/\/stock/);
      await ctx.close();
    });
    await step("PDF buttons: rows of Requests, Purchase Orders and Receiving, report sections and stock lists all save a real PDF", async () => {
      const fs = await import("node:fs");
      const seen: string[] = [];
      for (const path of ["/requests", "/pos", "/receiving", "/reports", "/reports?act=today", "/stock", "/stock?tab=tools", new URL(poUrl).pathname, new URL(reqUrl).pathname]) {
        await test.goto(`${BASE}${path}`);
        const hrefs = await test.locator('a[href*="/api/pdf/"][href*="dl=1"]').evaluateAll((els) => els.map((e) => e.getAttribute("href")!));
        assert.ok(hrefs.length, `${path} has PDF buttons`);
        for (const h of hrefs) {
          if (seen.includes(h)) continue;
          seen.push(h);
          const r = await test.request.get(BASE + h);
          assert.equal(r.status(), 200, h);
          assert.match(r.headers()["content-disposition"], /^attachment; filename="[\w.-]+\.pdf"$/, h);
          const body = await r.body();
          assert.equal(body.subarray(0, 5).toString(), "%PDF-", h);
          if (process.env.MR_SHOTS) fs.writeFileSync(`${process.env.MR_SHOTS}/${h.split("?")[0].replace(/\W+/g, "_")}${h.includes("tab=tools") ? "_tools" : ""}.pdf`, body);
        }
      }
      for (const want of ["request/", "po/", "grn/", "report/all", "report/status", "report/activity", "stock/balances", "stock/movements", "stock/tools-out", "stock/expiring"])
        assert.ok(seen.some((h) => h.includes(`/api/pdf/${want}`)), want);
      await test.goto(`${BASE}/requests`);
      const papers = test.locator("tbody tr").filter({ hasText: /MRF-JVC-\d{4}-0001/ }).getByRole("group", { name: "Download PDFs" });
      assert.deepEqual((await papers.getByRole("link").allInnerTexts()).map((t) => t.trim()), ["MRF", "LPO", "GRN", "GIN"], "one button per paper in the request's row");
      const [file] = await Promise.all([test.waitForEvent("download"), test.locator("tbody").getByRole("link", { name: /^Download MRF-.* as PDF$/ }).first().click()]);
      assert.match(file.suggestedFilename(), /^MRF-JVC-\d{4}-\d{4}\.pdf$/);
      assert.equal(new URL(test.url()).pathname, "/requests", "the list stays open");
      // Page access still applies: the engineer has no role and neither page
      for (const u of ["report/all", "stock/balances", "grn/1", "po/1"]) assert.equal((await eng.request.get(`${BASE}/api/pdf/${u}`)).status(), 404, u);
      for (const u of ["report/constructor", "stock/nothing"]) assert.equal((await test.request.get(`${BASE}/api/pdf/${u}`)).status(), 404, u);
    });
    await step("latest movements on Stock filter by period and dates, and stay on the Tools tab", async () => {
      for (const [url, heading] of [["/stock", "Latest material movements"], ["/stock?tab=tools", "Latest tool movements"]]) {
        await test.goto(BASE + url);
        await test.getByRole("heading", { name: heading }).waitFor();
        const tabs = test.getByRole("navigation", { name: "Movement period" });
        await tabs.getByRole("link", { name: "This month" }).click();
        await test.waitForURL(/act=month/);
        await test.getByLabel("From date").fill("2020-01-01");
        await test.getByLabel("To date").fill("2020-01-31");
        await test.getByRole("button", { name: "Show dates" }).click();
        await test.getByText("No movements in this period.").waitFor();
        await test.getByRole("heading", { name: heading }).waitFor();
        await tabs.getByRole("link", { name: "All" }).click();
        await test.getByText(/movements? · all history/).waitFor();
        await test.getByRole("heading", { name: heading }).waitFor();
      }
    });
    await step("report bars open exactly the records they count", async () => {
      const card = (title: string) => test.locator("section", { has: test.getByRole("heading", { name: title, exact: true }) });
      for (const [title, path, all] of [["Requests by status", "/requests", false], ["Requests by project", "/requests", true], ["Spend by supplier", "/pos", true], ["Spend by project", "/pos", true], ["Spend by month", "/pos", true]] as const) {
        await test.goto(`${BASE}/reports`);
        const bar = card(title).getByRole("listitem").first();
        const value = (await bar.locator(".tabular-nums").innerText()).trim();
        await bar.locator(".bg-indigo-500").click(); // the bar itself, not its label
        await test.waitForURL((u) => u.pathname === path && u.searchParams.get("report") === "1");
        await test.getByText("From the report:").waitFor();
        if (path === "/pos") await test.getByText(`AED ${value}`).waitFor();
        else {
          const chip = test.getByRole("group", { name: "Filter by status" }).locator("button[aria-pressed=true]");
          assert.equal((await chip.innerText()).replace(/\D/g, ""), value, title);
          assert.equal(/^All/.test(await chip.innerText()), all, title);
        }
      }
      await test.getByRole("link", { name: "Back to report" }).click();
      await test.getByRole("heading", { name: "History & Reports" }).waitFor();
    });
    await step("reports load with tiles and the CSV export downloads", async () => {
      await test.goto(`${BASE}/reports`);
      await test.getByText("Awaiting approval").waitFor();
      const [dl] = await Promise.all([test.waitForEvent("download"), test.getByRole("link", { name: "Export CSV" }).click()]);
      const csv = fs.readFileSync((await dl.path())!, "utf8");
      assert.match(csv, new RegExp(number));
      assert.match(csv, /Closed/);
    });
    await step("settings, users and outbox pages open for Test; hidden from the engineer", async () => {
      for (const p of ["/settings", "/users", "/outbox", "/stock", "/pos", "/approvals"]) {
        const r = await test.goto(`${BASE}${p}`);
        assert.equal(r!.status(), 200, p);
      }
      await eng.goto(`${BASE}/settings`);
      await eng.waitForURL(/\/requests\?err=/);
      assert.match(await flash(eng), /do not have access to that page/);
      assert.equal(await eng.getByRole("link", { name: "Settings" }).count(), 0);
    });
    await step("settings: Automatic reminders tab saves a threshold and can run the reminders now", async () => {
      await test.goto(`${BASE}/settings`);
      await test.getByRole("tab", { name: "Automatic reminders" }).click();
      await test.getByLabel("Remind the approver after (hours waiting)").fill("12");
      await test.getByRole("button", { name: "Save reminders" }).click();
      await test.waitForURL(/\/settings\?ok=/);
      assert.match(await flash(test), /Settings saved/);
      await test.getByRole("tab", { name: "Automatic reminders" }).click();
      assert.equal(await test.getByLabel("Remind the approver after (hours waiting)").inputValue(), "12");
      await test.getByRole("button", { name: "Run reminders now" }).click();
      await test.getByText(/Reminders run/).waitFor();
    });
    await step("page access: the engineer sees only My Requests until Test ticks Stock for them", async () => {
      await eng.goto(`${BASE}/requests`);
      const menu = eng.getByRole("navigation").first();
      for (const label of ["Approvals", "Purchase Orders", "Stock", "Settings", "Users"]) assert.equal(await menu.getByRole("link", { name: label, exact: true }).count(), 0, label);
      await test.goto(`${BASE}/users`);
      const row = test.locator("tr", { hasText: "engineer@demo.local" });
      await row.getByLabel("Stock for Site Engineer (demo)").check();
      await row.getByRole("button", { name: /Save page access/ }).click();
      await test.waitForURL(/ok=/);
      assert.match(await flash(test), /Page access saved for Site Engineer/);
      await eng.goto(`${BASE}/stock`);
      await eng.getByRole("heading", { name: "Stock" }).waitFor();
      await test.goto(`${BASE}/users`);
      await test.locator("tr", { hasText: "engineer@demo.local" }).getByLabel("Stock for Site Engineer (demo)").uncheck();
      await test.locator("tr", { hasText: "engineer@demo.local" }).getByRole("button", { name: /Save page access/ }).click();
      await test.waitForURL(/ok=/);
      await eng.goto(`${BASE}/stock`);
      await eng.waitForURL(/\/requests\?err=/);
    });
    await step("requests list shows each request's progress, the same as on its own page", async () => {
      await test.goto(`${BASE}/requests`);
      const bars = test.getByRole("img", { name: /^Progress: / });
      assert.ok(await bars.count() > 1);
      const seen = await bars.first().evaluate((el) => ({ bar: el.getBoundingClientRect().right, box: el.closest(".overflow-x-auto")!.getBoundingClientRect().right }));
      assert.ok(seen.bar < seen.box, `the progress is on screen on a laptop without scrolling: ${JSON.stringify(seen)}`);
      assert.equal(await test.locator(".overflow-x-auto").first().evaluate((el) => el.scrollWidth - el.clientWidth), 0, "the whole list fits a laptop");
      await test.getByRole("img", { name: "Progress: 7 of 7 steps done" }).first().waitFor();
      if (process.env.MR_SHOTS) await test.screenshot({ path: `${process.env.MR_SHOTS}/list_progress.png`, fullPage: true });
      for (const i of [0, 1]) {
        await test.goto(`${BASE}/requests`);
        const row = test.locator("tbody tr").filter({ has: bars }).nth(i);
        const [, done, all] = (await row.getByRole("img", { name: /^Progress: / }).getAttribute("aria-label"))!.match(/(\d+) of (\d+)/)!;
        await row.getByRole("link").first().click();
        const full = test.getByRole("list", { name: "Progress" });
        await full.waitFor();
        assert.equal(await full.getByRole("listitem").count(), Number(all));
        assert.equal(await full.getByText("(done)").count(), Number(done));
      }
    });
    await step("users: Test adds a user and deletes them for good, after a warning; no Delete on your own row", async () => {
      await test.goto(`${BASE}/users`);
      assert.equal(await test.getByRole("button", { name: "Delete Test permanently" }).count(), 0);
      await test.locator("#u_name").fill("Temp Person"); await test.locator("#u_email").fill("temp@demo.local"); await test.locator("#u_pw").fill("secret12");
      await test.getByRole("button", { name: "Add user" }).click();
      await test.getByText("Temp Person added.").waitFor();
      const del = test.getByRole("button", { name: "Delete Temp Person permanently" });
      await del.click();
      const ask = test.getByRole("alertdialog");
      await ask.getByText(/This cannot be undone/).waitFor();
      await test.waitForTimeout(300);
      if (process.env.MR_SHOTS) await test.screenshot({ path: `${process.env.MR_SHOTS}/delete_user.png` });
      await ask.getByRole("button", { name: "Go back" }).click();
      await del.click();
      await ask.getByRole("button", { name: "Delete permanently" }).click();
      await test.getByText("Temp Person is deleted for good.").waitFor();
      assert.equal(await del.count(), 0);
    });
    await step("admin: requests not closed yet blink, with a count that filters the list", async () => {
      await test.goto(`${BASE}/requests`);
      const bar = test.getByRole("link", { name: /not closed yet|Every request is closed/ });
      await bar.waitFor();
      const open = await test.locator('[aria-label="Not closed yet"]').count();
      const text = await bar.innerText();
      if (open) {
        assert.match(text, new RegExp(`${open} requests? (is|are) not closed yet`));
        assert.ok(await test.locator(".blink").count() >= open, "dots and status badges blink");
        await bar.click();
        await test.waitForURL(/open=1/);
        assert.equal(await test.locator("tbody tr").count(), open, "filtered to the requests not closed");
      } else assert.match(text, /Every request is closed/);
      await eng.goto(`${BASE}/requests`);
      assert.equal(await eng.getByText(/not closed yet|Every request is closed/).count(), 0, "only the admin sees it");
    });
    await step("non-admins see only their own requests; the coordinator's other work is under Waiting for me", async () => {
      await coord.goto(`${BASE}/requests`);
      await coord.getByRole("heading", { name: "My Requests" }).waitFor();
      assert.equal(await coord.getByRole("link", { name: number }).count(), 0, "the engineer's request is not in the coordinator's list");
      await test.goto(`${BASE}/requests`);
      await test.getByRole("link", { name: number }).first().waitFor();
    });

    console.log("\nDelete a draft with the confirm dialog");
    await step("engineer saves a draft and deletes it", async () => {
      await eng.goto(`${BASE}/requests/new?manual=1`);
      await eng.getByLabel("Required by (date and time) *").fill(`${dubai(2)}T08:00`);
      await eng.locator("#d0").fill("Gloves");
      await eng.locator("#u0").selectOption("pair");
      await eng.locator("#q0").fill("10");
      await eng.getByRole("button", { name: "Save draft" }).click();
      await eng.waitForURL(/ok=Draft/);
      await eng.getByRole("button", { name: "Delete" }).click();
      await eng.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      await eng.waitForURL(/\/requests\?ok=/);
      assert.match(await flash(eng), /deleted/);
    });

    assert.deepEqual(pageErrors, [], "no browser errors");
    console.log(`\nAll ${passed} UI checks passed.\n`);
  } finally {
    await browser.close();
    server.kill();
    await adminQuery(`DROP DATABASE IF EXISTS \`${DB.DB_NAME}\``).catch(() => {});
  }
}

main().catch(() => process.exit(1));
