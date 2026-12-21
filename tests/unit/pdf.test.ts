// lib/pdf.ts drives a headless Chrome/Edge through playwright. Only chromePath() is tested here: page()/render()
// are private and htmlToPdf() would launch a browser, which these tests must not do.
import { TEST_DIR } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// The candidate list is read when the module loads, so MR_CHROME_PATH is set first.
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
