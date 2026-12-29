// The same save arriving twice is done once (lib/once.ts).
import { freshDb, refuses } from "./_setup";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { run, val } from "../../lib/db";
import { UnsureError, once } from "../../lib/once";
import { MrError } from "../../lib/queries";

before(async () => { await freshDb(); });
const rows = async () => Number(await val("SELECT COUNT(*) FROM mr_once"));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("sent again after it was saved: the first answer comes back and nothing runs twice", async () => {
  let n = 0;
  const save = () => once("key-aaaaaaaa", 1, async () => ({ id: ++n, notice: "Saved." }));
  assert.deepEqual(await save(), { id: 1, notice: "Saved." });
  assert.deepEqual(await save(), { id: 1, notice: "Saved." });
  assert.equal(n, 1);
  assert.equal((await once("key-aaaaaaaa", 2, async () => ({ id: ++n }))).id, 2, "another person's key is their own");
});

test("both at the same moment: one works, the other waits for its answer", async () => {
  let n = 0;
  const save = () => once("key-bbbbbbbb", 1, async () => { await pause(500); return { id: ++n }; });
  const got = await Promise.all([save(), save(), save()]);
  assert.deepEqual(got, [{ id: 1 }, { id: 1 }, { id: 1 }]);
});

test("a refusal frees the key: put it right and send again", async () => {
  const before = await rows();
  await refuses(() => once("key-cccccccc", 1, async () => { throw new MrError("Quantity is missing."); }), /Quantity is missing/);
  assert.equal(await rows(), before);
  assert.equal(await once("key-cccccccc", 1, async () => "ok"), "ok");
  // An answer that is not a save (the chat still needs something) is not kept either.
  assert.deepEqual(await once("key-dddddddd", 1, async () => ({ ok: false }), (r) => r.ok), { ok: false });
  assert.deepEqual(await once("key-dddddddd", 1, async () => ({ ok: true }), (r) => r.ok), { ok: true });
});

test("the first one never finished: it is not done again, the person is told to look", async () => {
  await run("INSERT INTO mr_once (k, created_at) VALUES ('1:key-eeeeeeee', ?)", new Date().toISOString());
  let n = 0;
  await refuses(() => once("key-eeeeeeee", 1, async () => ++n, () => true, 700), /may be saved.*Look in the list/);
  assert.equal(n, 0);
});

test("no key or a strange one: saved as before, nothing remembered", async () => {
  const before = await rows();
  let n = 0;
  for (const k of [undefined, null, "", "short", "x".repeat(65), "bad key!!!!"]) await once(k, 1, async () => ++n);
  assert.equal(n, 6);
  assert.equal(await rows(), before);
});

test("broken off by an unexpected error: it may be saved, so it is not done again and the person is told at once", async () => {
  let n = 0;
  await assert.rejects(() => once("key-ffffffff", 1, async () => { n++; throw new Error("connection lost"); }), /connection lost/);
  const t = Date.now();
  await assert.rejects(() => once("key-ffffffff", 1, async () => ++n), UnsureError);
  assert.equal(n, 1);
  assert.ok(Date.now() - t < 2000, "no waiting");
});
