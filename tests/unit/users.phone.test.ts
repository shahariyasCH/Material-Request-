// Phone number on user accounts: required when a user is added, cleaned to one form, and marked as WhatsApp or not.
import { freshDb, helpers, refuses } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { one } from "../../lib/db";
import * as mr from "../../lib/mr";

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => { await freshDb(); H = await helpers(); });

test("cleanPhone: drops spaces and dashes, turns 00 and UAE local numbers into +971, refuses letters", () => {
  assert.equal(mr.cleanPhone("+971 50-123 4567"), "+971501234567");
  assert.equal(mr.cleanPhone("00971 50 123 4567"), "+971501234567");
  assert.equal(mr.cleanPhone("050 123 4567"), "+971501234567");
  assert.equal(mr.cleanPhone("(04) 123-4567"), "041234567");
  assert.equal(mr.cleanPhone("  "), "");
  assert.throws(() => mr.cleanPhone("call me"), /digits only/);
  assert.throws(() => mr.cleanPhone("12345"), /digits only/);
});

test("a new user needs a phone number; it is saved with the WhatsApp tick", async () => {
  const base = { name: "New Keeper", email: "newkeeper@demo.local", password: "secret12" };
  await refuses(async () => mr.createUser(await H.test(), base), /Phone number is required/);
  const id = (await mr.createUser(await H.test(), { ...base, phone: "050 111 2222", phone_whatsapp: "1" })).id!;
  const u = await one<any>("SELECT phone, phone_whatsapp FROM users WHERE id=?", id);
  assert.equal(u.phone, "+971501112222");
  assert.equal(Number(u.phone_whatsapp), 1);
});

test("Owner/Admin changes a phone; others cannot; clearing it also clears WhatsApp", async () => {
  const id = await H.uid("store@demo.local");
  await refuses(async () => mr.setUserPhone(await H.eng(), id, "0501234567", "1"), /Only Owner\/Admin/);
  const r = await mr.setUserPhone(await H.test(), id, "0501234567", "1");
  assert.match(r.notice!, /Phone saved/);
  assert.equal((await mr.setUserPhone(await H.test(), id, "+971 50 123 4567", "1")).notice, "No change.");
  await mr.setUserPhone(await H.test(), id, "", "1");
  const u = await one<any>("SELECT phone, phone_whatsapp FROM users WHERE id=?", id);
  assert.equal(u.phone, null);
  assert.equal(Number(u.phone_whatsapp), 0);
});
