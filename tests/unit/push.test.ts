import { freshDb, helpers } from "./_setup";
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import webpush from "web-push";
import { all, one, run } from "../../lib/db";
import * as mr from "../../lib/mr";
import { APP_URL } from "../../lib/mail";
import { pushCount, pushFromEmail, pushIdle, pushPublicKey, removeSub, saveSub, sendPush, validSub, vapidKeys } from "../../lib/push";

let H: Awaited<ReturnType<typeof helpers>>;
// The push services (Google, Apple, Mozilla) are replaced by a recorder; "gone" phones answer 410 like a real one.
const sent: { endpoint: string; payload: any; opts: any }[] = [];
const real = webpush.sendNotification;
(webpush as any).sendNotification = async (sub: any, payload: string, opts: any) => {
  if (sub.endpoint.includes("gone")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
  if (sub.endpoint.includes("down")) throw Object.assign(new Error("Server error"), { statusCode: 500 });
  sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), opts });
  return { statusCode: 201, body: "", headers: {} };
};
after(() => { (webpush as any).sendNotification = real; });
beforeEach(async () => { await freshDb(); H = await helpers(); sent.length = 0; });

/** A phone's subscription, with a real P-256 key so the message can really be encrypted for it. */
function phone(endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`) {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return { endpoint, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } };
}

test("keys: made once, kept in the database, the same every time", async () => {
  const a = await vapidKeys();
  assert.match(a.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(await pushPublicKey(), a.publicKey);
  assert.equal((await one<any>("SELECT public_key FROM app_push_keys WHERE id=1")).public_key, a.publicKey);
});

test("a phone's subscription is checked before it is saved", () => {
  const p = phone();
  assert.deepEqual(validSub(p), p);
  assert.equal(validSub({ ...p, endpoint: "http://evil.example/x" }), null, "https only");
  assert.equal(validSub({ endpoint: p.endpoint, keys: { p256dh: "a b", auth: p.keys.auth } }), null);
  assert.equal(validSub({ endpoint: p.endpoint }), null);
  assert.equal(validSub(null), null);
});

test("turned on, sent to every phone of that person only, really encrypted; turned off, nothing", async () => {
  const eng = (await H.eng()).who.id, store = (await H.store()).who.id;
  const p1 = phone(), p2 = phone(), other = phone();
  await saveSub(eng, p1, "Android · Chrome");
  await saveSub(eng, p2, "iPhone/iPad · Safari");
  await saveSub(store, other);
  await saveSub(eng, p1, "Android · Chrome"); // the same phone again: still one row
  assert.equal(await pushCount(eng), 2);
  assert.equal(await sendPush([eng], { title: "Approval needed: MRF-1", body: "Plywood 5 sheet", url: "/approvals" }), 2);
  assert.deepEqual(sent.map((s) => s.endpoint).sort(), [p1.endpoint, p2.endpoint].sort());
  assert.deepEqual(sent[0].payload, { title: "Approval needed: MRF-1", body: "Plywood 5 sheet", url: "/approvals" });
  assert.equal(sent[0].opts.vapidDetails.publicKey, await pushPublicKey());
  // The real library builds a valid encrypted request for the phone's key, signed with the app's key.
  const d = webpush.generateRequestDetails(p1, JSON.stringify(sent[0].payload), sent[0].opts);
  assert.equal(d.headers["Content-Encoding"], "aes128gcm");
  assert.match(String(d.headers.Authorization), /^vapid t=.+, k=/);
  await removeSub(eng, p1.endpoint);
  await removeSub(store, p2.endpoint); // not theirs: nothing happens
  assert.equal(await pushCount(eng), 1);
});

test("a phone that is gone is forgotten; one that fails for now is kept", async () => {
  const eng = (await H.eng()).who.id;
  await saveSub(eng, phone("https://fcm.googleapis.com/fcm/send/gone-1"));
  await saveSub(eng, phone("https://fcm.googleapis.com/fcm/send/down-1"));
  assert.equal(await sendPush([eng], { title: "x" }), 0);
  const left = await all<any>("SELECT endpoint, fails FROM mr_push_subs WHERE user_id=?", eng);
  assert.equal(left.length, 1);
  assert.match(left[0].endpoint, /down-1/);
  assert.equal(left[0].fails, 1);
  assert.equal(await sendPush([], { title: "x" }), 0);
});

test("from an email: subject as title, first lines as text, the app page (never the one-click approve link)", () => {
  const html = `<p>Dear Sam,</p><p>MRF-JVC-1 needs your approval.</p><p>Plywood 18mm: 5 sheet</p>
    <a href="${APP_URL}/email/request?t=abc&amp;a=approve">Approve</a><a href="${APP_URL}/email/request?t=abc&amp;a=reject">Reject</a>
    <a href="${APP_URL}/requests/12">Open request</a>`;
  const m = pushFromEmail("Approval needed: MRF-JVC-1", html, "Dear Sam,\nMRF-JVC-1 needs your approval.\nPlywood 18mm: 5 sheet\nhttps://x", APP_URL);
  assert.deepEqual(m, { title: "Approval needed: MRF-JVC-1", body: "MRF-JVC-1 needs your approval. Plywood 18mm: 5 sheet", url: "/requests/12", tag: "/requests/12" });
  assert.equal(pushFromEmail("x", `<a href="${APP_URL}/email/po?t=z&amp;a=approve">A</a>`, "", APP_URL).url, "/approvals");
  assert.equal(pushFromEmail("x", "", "", APP_URL).url, "/home");
});

test("every email the app sends also pops up on that person's phone", async () => {
  const approver = (await H.test()).who.id;
  const p = phone();
  await saveSub(approver, p);
  const id = (await mr.saveDraft(await H.eng(), null, H.header({ type: "mixed" }), [{ description: "Plywood 18mm", unit: "sheet", qty: 5, est_price: 10 }])).id!;
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?,'agent_stock','1') ON DUPLICATE KEY UPDATE value='1'", H.madar);
  await mr.submitRequest(await H.eng(), id);
  await pushIdle();
  const mine = sent.filter((s) => s.endpoint === p.endpoint);
  assert.ok(mine.length >= 1, "the approver's phone got a notification");
  assert.ok(mine.some((s) => /MRF|approv/i.test(s.payload.title)), JSON.stringify(mine.map((s) => s.payload.title)));
  assert.ok(mine.every((s) => s.payload.url.startsWith("/") && !s.payload.url.includes("a=approve")));
});

test("a deleted user's phones are removed", async () => {
  const eng = (await H.eng()).who.id;
  await saveSub(eng, phone());
  await mr.deleteUser(await H.test(), eng);
  assert.equal(await pushCount(eng), 0);
});
