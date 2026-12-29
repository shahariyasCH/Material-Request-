// lib/pdf.ts drives a headless Chrome/Edge through playwright. Only chromePath() and printPage() are tested here: page()/render()
// are private and htmlToPdf() would launch a browser, which these tests must not do.
import { TEST_DIR } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const fake = path.join(TEST_DIR, "fake-chrome.exe");
fs.writeFileSync(fake, "");
process.env.MR_CHROME_PATH = fake;

test("chromePath: MR_CHROME_PATH comes first when the file exists", async () => {
  const { chromePath } = await import("../../lib/pdf");
  assert.equal(chromePath(), fake);
});

test("chromePath: a missing MR_CHROME_PATH falls through to the usual install places (or undefined)", async () => {
  const { chromePath } = await import("../../lib/pdf");
  fs.rmSync(fake);
  const p = chromePath();
  assert.notEqual(p, fake);
  if (p !== undefined) {
    assert.ok(fs.existsSync(p));
    assert.match(p, /chrome|msedge|chromium/i);
  }
});

test("MR_CHROME_PATH=off: no PDFs, as on shared hosting", async () => {
  const { canMakePdf, chromePath, htmlToPdf } = await import("../../lib/pdf");
  process.env.MR_CHROME_PATH = "off";
  assert.equal(chromePath(), undefined);
  assert.equal(canMakePdf(), false);
  assert.equal(await htmlToPdf("<p>x</p>", "x.pdf"), null);
});

test("printPage: a proper phone page with the two buttons, which are not printed", async () => {
  const { printPage } = await import("../../lib/pdf");
  const p = printPage('<div><table class="mr-rt"></table>LPO</div>', "LPO-2026-0001.pdf");
  assert.match(p, /^<!doctype html>/);
  assert.match(p, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.match(p, /<title>LPO-2026-0001<\/title>/, "the name offered when saving as PDF");
  assert.match(p, /<a href="\/home" id="back">Back to the app<\/a>/);
  assert.match(p, /<button type="button" onclick="print\(\)">Print \/ Save as PDF<\/button>/);
  assert.match(p, /@media print\{\.bar\{display:none!important\}/);
  assert.match(p, /size:A4 portrait/);
  assert.match(p, /<div class="doc">/);
  const list = printPage("<div>list</div>", "Stock <1>", { landscape: true, footer: "Madar & co" });
  assert.match(list, /size:A4 landscape/);
  assert.match(list, /<div class="doc wide">/, "lists keep their width and slide sideways on a phone");
  assert.match(list, /Madar &amp; co/);
  assert.match(list, /<title>Stock &lt;1&gt;<\/title>/);
});
