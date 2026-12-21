import "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLE_PAGES, ROLES, PAGES, UNITS, amountInWords, money, qtyFmt, statusTone } from "../../lib/shared";

test("amountInWords: matches the LPO 021 wording", () => {
  assert.equal(amountInWords(3045), "Three Thousand Forty Five dirhams only");
  assert.equal(amountInWords(0), "Zero dirhams only");
  assert.equal(amountInWords(1), "One dirhams only");
  assert.equal(amountInWords(19), "Nineteen dirhams only");
  assert.equal(amountInWords(100), "One Hundred dirhams only");
  assert.equal(amountInWords(1_000_000), "One Million dirhams only");
  assert.equal(amountInWords(2_500_000_015), "Two Billion Five Hundred Million Fifteen dirhams only");
});

test("amountInWords: fils, rounded to 2 decimals", () => {
  assert.equal(amountInWords(12.5), "Twelve dirhams and Fifty fils only");
  assert.equal(amountInWords(0.05), "Zero dirhams and Five fils only");
  assert.equal(amountInWords(9.999), "Ten dirhams only");
});

test("money: two decimals with thousands separators; null is 0.00", () => {
  assert.equal(money(3045), "3,045.00");
  assert.equal(money(1234567.891), "1,234,567.89");
  assert.equal(money(null), "0.00");
  assert.equal(money(undefined), "0.00");
});

test("qtyFmt: whole numbers plain, up to 3 decimals otherwise", () => {
  assert.equal(qtyFmt(5), "5");
  assert.equal(qtyFmt(2.5), "2.5");
  assert.equal(qtyFmt(1.23456), "1.235");
  assert.equal(qtyFmt(null), "0");
});

test("statusTone: colour family per status", () => {
  assert.match(statusTone("rejected"), /red/);
  assert.match(statusTone("cancelled"), /red/);
  for (const s of ["closed", "issued", "returned", "fully_delivered", "ready_to_close"]) assert.match(statusTone(s), /emerald/);
  for (const s of ["pending_approval", "draft"]) assert.match(statusTone(s), /amber/);
  assert.match(statusTone("tools_out"), /violet/);
  assert.match(statusTone("anything_else"), /sky/);
});

test("constants: units are unique; every role's pages are real pages", () => {
  assert.equal(new Set(UNITS).size, UNITS.length);
  for (const [role, pages] of Object.entries(ROLE_PAGES)) {
    assert.ok(role in ROLES || role === "requester", `unknown role ${role}`);
    for (const p of pages) assert.ok(p in PAGES, `${role} → unknown page ${p}`);
  }
});
