import { freshDb, helpers } from "./_setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { all, one, run, val } from "../../lib/db";
import * as mail from "../../lib/mail";
import { now } from "../../lib/time";

// Safety: with SMTP_HOST empty, smtpReady() is false, so emailEnabled() is false and sendMail() never calls deliver()
// (the only place a mail server is contacted, besides sendTestMail/resendMail, which both stop on emailOffReason()).
const lastId = async () => Number(await val("SELECT COALESCE(MAX(id),0) FROM mr_mail_log"));
const since = async (id: number) => await all<any>("SELECT * FROM mr_mail_log WHERE id>? ORDER BY id", id);

test("no mail server in tests: smtpReady is false and email is off", async () => {
  assert.equal(process.env.SMTP_HOST, "");
  assert.equal(mail.smtpReady(), false);
  assert.equal(await mail.emailEnabled(), false);
  assert.equal(await mail.emailOffReason(), "no mail server is set up in .env.local");
});

test("smtpReady needs host, user and password together", () => {
  const keep = { ...process.env };
  try {
    process.env.SMTP_HOST = "smtp.invalid"; process.env.SMTP_USER = "u"; process.env.SMTP_PASS = "";
    assert.equal(mail.smtpReady(), false);
    process.env.SMTP_PASS = "p";
    assert.equal(mail.smtpReady(), true);
    process.env.SMTP_USER = "";
    assert.equal(mail.smtpReady(), false);
  } finally {
    process.env.SMTP_HOST = keep.SMTP_HOST ?? ""; process.env.SMTP_USER = keep.SMTP_USER ?? ""; process.env.SMTP_PASS = keep.SMTP_PASS ?? "";
  }
  assert.equal(mail.smtpReady(), false);
});

test("email settings: defaults, save, trim, 80-char limit, empty name falls back", async () => {
  await freshDb();
  const h = await helpers();
  const s0 = await mail.emailSettings();
  assert.equal(s0.enabled, true, "on by default");
  assert.equal(s0.from_name, "Procurement");
  await mail.saveEmailSettings(await h.uid(h.TEST), false, "  Ain Alreem Properties  ");
  const s1 = await mail.emailSettings();
  assert.equal(s1.enabled, false);
  assert.equal(s1.from_name, "Ain Alreem Properties");
  assert.match(String(s1.updated_at), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(Number(await val("SELECT updated_by FROM app_email_settings WHERE id=1")), await h.uid(h.TEST));
  assert.equal(await mail.emailOffReason(), "email is turned off in Settings → Email", "the master switch is reported before the missing server");
  await mail.saveEmailSettings(await h.uid(h.TEST), true, "x".repeat(100));
  assert.equal((await mail.emailSettings()).from_name.length, 80);
  await mail.saveEmailSettings(await h.uid(h.TEST), true, "   ");
  assert.equal((await mail.emailSettings()).from_name, "Procurement");
  assert.equal(Number(await val("SELECT COUNT(*) FROM app_email_settings")), 1, "always one row");
});

test("undeliverable: made-up and reserved domains only", () => {
  for (const e of ["store@demo.local", "a@local", "x@localhost", "x@foo.test", "x@foo.example", "x@foo.invalid", "x@example.com", "X@EXAMPLE.ORG", "y@example.net", " store@demo.local "])
    assert.equal(mail.undeliverable(e), true, e);
  for (const e of ["tenantcare@ainalreempro.com", "someone@gmail.com", "a@notlocal", "a@test.com", "a@local.ae", "a@examples.com", "a@localhost.ae"])
    assert.equal(mail.undeliverable(e), false, e);
});

test("sendMail with no mail server: saved in the Outbox as 'off', with sender and reply-to", async () => {
  await freshDb();
  const h = await helpers();
  const m = await lastId();
  const r = await mail.sendMail(h.madar, { email: "boss@ainalreempro.com", name: "Boss" }, "Hello", "<p>Hi</p>", { name: "Sruthy Suresh", email: "sruthy@ainalreempro.com" });
  assert.equal(r, "off");
  const [row] = await since(m);
  assert.equal(row.status, "off");
  assert.equal(row.to_addr, "boss@ainalreempro.com");
  assert.equal(row.intended_to, "boss@ainalreempro.com");
  assert.equal(row.subject, "Hello");
  assert.equal(row.html, "<p>Hi</p>");
  assert.equal(row.company_id, h.madar);
  assert.equal(row.from_name, "Sruthy Suresh via Procurement");
  assert.equal(row.reply_to, "sruthy@ainalreempro.com");
  assert.equal(row.attachments, null);
  assert.equal(row.error, null);
});

test("sendMail: no sender → company name only, no reply-to; quotes and line breaks stripped from the name", async () => {
  await freshDb();
  const h = await helpers();
  await mail.saveEmailSettings(await h.uid(h.TEST), true, 'Ain "Alreem"');
  let m = await lastId();
  await mail.sendMail(h.madar, { email: "a@ainalreempro.com" }, "S", "<p>x</p>");
  assert.equal((await since(m))[0].from_name, "Ain Alreem");
  assert.equal((await since(m))[0].reply_to, null);
  m = await lastId();
  await mail.sendMail(h.madar, { email: "a@ainalreempro.com" }, "S", "<p>x</p>", { name: 'Bad"Name\r\nBcc: x', email: null });
  assert.equal((await since(m))[0].from_name, "BadNameBcc: x via Ain Alreem");
  assert.equal((await since(m))[0].reply_to, null);
});

test("sendMail: master switch off → 'off'; made-up address → 'skipped' (even when off)", async () => {
  await freshDb();
  const h = await helpers();
  await mail.saveEmailSettings(await h.uid(h.TEST), false, "Procurement");
  let m = await lastId();
  assert.equal(await mail.sendMail(h.madar, { email: "boss@ainalreempro.com" }, "S", "x"), "off");
  assert.equal((await since(m))[0].status, "off");
  m = await lastId();
  assert.equal(await mail.sendMail(h.madar, { email: "store@demo.local" }, "S", "x"), "skipped");
  assert.equal((await since(m))[0].status, "skipped");
});

test("sendMail keeps PDF attachments as JSON (made only when actually sent)", async () => {
  await freshDb();
  const h = await helpers();
  const m = await lastId();
  const files = [{ filename: "MRF-1.pdf", html: "<h1>MRF</h1>", landscape: true, footer: "f" }];
  await mail.sendMail(h.madar, { email: "a@ainalreempro.com" }, "S", "x", null, files);
  assert.deepEqual(JSON.parse((await since(m))[0].attachments), files);
});

test("test mode (MR_MAIL_TEST_TO): [TEST] subject, banner, people without a role are redirected", async () => {
  await freshDb();
  const h = await helpers();
  process.env.MR_MAIL_TEST_TO = "qa.inbox@ainalreempro.com";
  try {
    let m = await lastId();
    // The engineer has no Procurement role → redirected to the test inbox.
    await mail.sendMail(h.madar, { email: "engineer@demo.local", name: "Site <Eng>" }, "Approved: X", "<p>body</p>");
    let row = (await since(m))[0];
    assert.equal(row.subject, "[TEST] Approved: X");
    assert.equal(row.to_addr, "qa.inbox@ainalreempro.com");
    assert.equal(row.intended_to, "engineer@demo.local");
    assert.equal(row.status, "off", "the test inbox is real, so it is not skipped (just off: no server)");
    assert.match(row.html, /^<div[^>]*>TEST MODE — meant for Site &lt;Eng&gt; &lt;engineer@demo\.local&gt;<\/div><p>body<\/p>$/);
    // A role holder (the Test approver) keeps their own address.
    m = await lastId();
    await mail.sendMail(h.madar, { email: h.TEST, name: "Test" }, "S", "x");
    row = (await since(m))[0];
    assert.equal(row.to_addr, h.TEST);
    assert.equal(row.subject, "[TEST] S");
    // A role holder with a made-up address is still skipped.
    m = await lastId();
    assert.equal(await mail.sendMail(h.madar, { email: "store@demo.local" }, "S", "x"), "skipped");
    assert.equal((await since(m))[0].to_addr, "store@demo.local");
    // An outside address (no user at all) is redirected too.
    m = await lastId();
    await mail.sendMail(h.madar, { email: "supplier@ainalreempro.com" }, "S", "x");
    assert.equal((await since(m))[0].to_addr, "qa.inbox@ainalreempro.com");
  } finally {
    process.env.MR_MAIL_TEST_TO = "";
  }
  const m = await lastId();
  await mail.sendMail(h.madar, { email: "engineer@demo.local" }, "Plain", "x");
  assert.equal((await since(m))[0].subject, "Plain", "test mode off again");
  assert.equal((await since(m))[0].to_addr, "engineer@demo.local");
});

test("sendToMany: dedupes (case-insensitive), skips ids, ignores no-email people; one HTML per person", async () => {
  await freshDb();
  const h = await helpers();
  const m = await lastId();
  const seen: string[] = [];
  const msg = await mail.sendToMany(h.madar, [
    { id: 1, name: "A", email: "a@ainalreempro.com" },
    { id: 2, name: "A again", email: "A@AinAlreemPro.com" },
    { id: 3, name: "Raiser", email: "r@ainalreempro.com" },
    { id: 4, name: "No email", email: "" },
    null as any,
    { id: 5, name: "B", email: "b@ainalreempro.com" },
  ], "Subj", (p) => { seen.push(p.email); return `<p>${p.name}</p>`; }, { skip: [3], what: "approval" });
  const rows = await since(m);
  assert.deepEqual(rows.map((r) => r.intended_to), ["a@ainalreempro.com", "b@ainalreempro.com"]);
  assert.deepEqual(seen, ["a@ainalreempro.com", "b@ainalreempro.com"]);
  assert.equal(rows[1].html, "<p>B</p>");
  assert.equal(msg, "Email is off (no mail server is set up in .env.local): approval email to A, B was not sent, only saved in the Outbox.");
});

test("sendToMany messages: nobody, only made-up addresses, more than three names", async () => {
  await freshDb();
  const h = await helpers();
  assert.equal(await mail.sendToMany(h.madar, [], "S", () => "x", { what: "approval", nobody: "no approver set" }), "No approval email sent: no approver set.");
  assert.equal(await mail.sendToMany(h.madar, [], "S", () => "x"), "No email sent: nobody to email for this step.");
  assert.equal(await mail.sendToMany(h.madar, [{ name: "Store", email: "store@demo.local" }], "S", () => "x", { what: "check-stock" }),
    "No check-stock email sent. Not sent to Store: not a real email address (saved in the Outbox).");
  const five = ["p1", "p2", "p3", "p4", "p5"].map((n) => ({ name: n, email: `${n}@ainalreempro.com` }));
  const msg = await mail.sendToMany(h.madar, [...five, { name: "Demo", email: "d@demo.local" }], "S", () => "x");
  assert.match(msg, /email to p1, p2, p3 and 2 more was not sent/);
  assert.match(msg, / Not sent to Demo: not a real email address/);
  await mail.saveEmailSettings(await h.uid(h.TEST), false, "Procurement");
  assert.match(await mail.sendToMany(h.madar, five.slice(0, 1), "S", () => "x"), /^Email is off \(email is turned off in Settings → Email\): email to p1/);
});

test("sendToMany passes the sender and the files to every email", async () => {
  await freshDb();
  const h = await helpers();
  const m = await lastId();
  const files = [{ filename: "a.pdf", html: "<p>pdf</p>" }];
  await mail.sendToMany(h.madar, [{ email: "a@ainalreempro.com" }, { email: "b@ainalreempro.com" }], "S", () => "x", { by: { name: "Rona", email: "rona@ainalreempro.com" }, files });
  for (const r of await since(m)) {
    assert.equal(r.from_name, "Rona via Procurement");
    assert.equal(r.reply_to, "rona@ainalreempro.com");
    assert.deepEqual(JSON.parse(r.attachments), files);
  }
});

test("outbox lists newest first, with a limit", async () => {
  await freshDb();
  const h = await helpers();
  for (const s of ["one", "two", "three"]) await mail.sendMail(h.madar, { email: "a@ainalreempro.com" }, s, "x");
  assert.deepEqual((await mail.outbox()).map((r) => r.subject).slice(0, 3), ["three", "two", "one"]);
  assert.equal((await mail.outbox(2)).length, 2);
});

test("one-click links: token is random, stored hashed, valid for 7 days, for that kind only", async () => {
  await freshDb();
  const h = await helpers();
  const t = await mail.createLink("request", 42, await h.uid(h.TEST));
  const t2 = await mail.createLink("request", 42, await h.uid(h.TEST));
  assert.notEqual(t, t2);
  assert.match(t, /^[A-Za-z0-9_-]{32}$/, "24 random bytes, URL-safe");
  assert.equal(Number(await val("SELECT COUNT(*) FROM mr_email_actions WHERE token_hash=?", t)), 0, "the token itself is never stored");
  const row = (await one<any>("SELECT * FROM mr_email_actions WHERE token_hash=?", crypto.createHash("sha256").update(t).digest("hex")))!;
  assert.equal(row.kind, "request");
  assert.equal(row.entity_id, 42);
  assert.equal(row.user_id, await h.uid(h.TEST));
  const days = (Date.parse(row.expires_at.replace(" ", "T") + "Z") - Date.parse(row.created_at.replace(" ", "T") + "Z")) / 864e5;
  assert.ok(Math.abs(days - 7) < 0.001, `7 days, got ${days}`);
  const c = await mail.checkLink(t, "request");
  assert.equal(c.ok, true);
  assert.equal((c as any).row.entity_id, 42);
  assert.deepEqual(await mail.checkLink(t, "po"), { ok: false, reason: "This link is not valid." }, "a request link is not a PO link");
  assert.deepEqual(await mail.checkLink("nonsense", "request"), { ok: false, reason: "This link is not valid." });
  assert.deepEqual(await mail.checkLink("", "request"), { ok: false, reason: "This link is not valid." });
  assert.deepEqual(await mail.checkLink(undefined as any, "request"), { ok: false, reason: "This link is not valid." });
});

test("one-click links: single use, expiry, replaced by a newer email", async () => {
  await freshDb();
  const h = await helpers();
  const u = await h.uid(h.TEST);
  // single use
  const a = await mail.createLink("po", 7, u);
  const ca = await mail.checkLink(a, "po");
  assert.ok(ca.ok);
  await mail.markLinkUsed((ca as any).row.id, "approve");
  const again = await mail.checkLink(a, "po");
  assert.equal(again.ok, false);
  assert.match((again as any).reason, /^This link was already used \(approve on \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\)\. Each link works once\.$/);
  // expired
  const b = await mail.createLink("po", 8, u);
  await run("UPDATE mr_email_actions SET expires_at=? WHERE entity_id=8", now(new Date(Date.now() - 1000)));
  assert.deepEqual(await mail.checkLink(b, "po"), { ok: false, reason: "This link expired (links last 7 days). Please decide in the app." });
  await run("UPDATE mr_email_actions SET expires_at=? WHERE entity_id=8", now(new Date(Date.now() + 60_000)));
  assert.ok((await mail.checkLink(b, "po")).ok, "still valid a minute before expiry");
  // replaced
  const c1 = await mail.createLink("request", 9, u);
  const c2 = await mail.createLink("request", 9, u);
  const other = await mail.createLink("request", 10, u);
  const usedLink = await mail.createLink("request", 9, u);
  await mail.markLinkUsed((await mail.checkLink(usedLink, "request") as any).row.id, "reject");
  await mail.replaceLinks("request", 9);
  for (const t of [c1, c2]) assert.match((await mail.checkLink(t, "request") as any).reason, /A newer email was sent for this, so this link was replaced/);
  assert.ok((await mail.checkLink(other, "request")).ok, "another request's link is untouched");
  assert.match((await mail.checkLink(usedLink, "request") as any).reason, /already used \(reject/, "a used link still says it was used");
  const fresh = await mail.createLink("request", 9, u);
  assert.ok((await mail.checkLink(fresh, "request")).ok, "the newest link works");
  // a used link wins over expiry in the message
  await run("UPDATE mr_email_actions SET expires_at='2000-01-01 00:00:00' WHERE kind='po' AND entity_id=7");
  assert.match((await mail.checkLink(a, "po") as any).reason, /already used/);
});

test("markLinkUsed without an action still reads well", async () => {
  await freshDb();
  const h = await helpers();
  const t = await mail.createLink("po", 1, await h.uid(h.TEST));
  await mail.markLinkUsed((await mail.checkLink(t, "po") as any).row.id, "");
  assert.match((await mail.checkLink(t, "po") as any).reason, /already used \(decision made on /);
});

test("resendMail: only a failed email of this company, and only when email is on", async () => {
  await freshDb();
  const h = await helpers();
  const mank = await h.company("AL MANKHOOL");
  await mail.sendMail(h.madar, { email: "a@ainalreempro.com" }, "S", "x");
  const id = await lastId();
  assert.deepEqual(await mail.resendMail(id, h.madar), { ok: false, message: "Only a failed email can be sent again." });
  assert.deepEqual(await mail.resendMail(999999, h.madar), { ok: false, message: "Email not found." });
  await run("UPDATE mr_mail_log SET status='failed', error='boom' WHERE id=?", id);
  assert.deepEqual(await mail.resendMail(id, mank), { ok: false, message: "Email not found." }, "another company's email");
  assert.deepEqual(await mail.resendMail(id, h.madar), { ok: false, message: "Email is off: no mail server is set up in .env.local." });
  assert.equal((await one<any>("SELECT status, error FROM mr_mail_log WHERE id=?", id))!.status, "failed", "left as it was");
  // An email with no company (e.g. the system) can be resent from any company.
  await run("UPDATE mr_mail_log SET company_id=NULL WHERE id=?", id);
  assert.equal((await mail.resendMail(id, mank)).message, "Email is off: no mail server is set up in .env.local.");
  await mail.saveEmailSettings(await h.uid(h.TEST), false, "Procurement");
  assert.equal((await mail.resendMail(id, h.madar)).message, "Email is off: email is turned off in Settings → Email.");
});

test("sendTestMail with email off: explains why, saves nothing, never connects", async () => {
  await freshDb();
  const h = await helpers();
  const m = await lastId();
  const r = await mail.sendTestMail(h.madar, { email: h.TEST, name: "Test" });
  assert.deepEqual(r, { ok: false, message: "Email is off: no mail server is set up in .env.local. Fill in SMTP_HOST, SMTP_USER and SMTP_PASS, then restart the app." });
  assert.equal(await lastId(), m);
  await mail.saveEmailSettings(await h.uid(h.TEST), false, "Procurement");
  const r2 = await mail.sendTestMail(h.madar, { email: h.TEST, name: "Test" });
  assert.match(r2.message, /^Email is off: email is turned off in Settings → Email\. Fill in SMTP_HOST/);
});

test("htmlToText: links become 'label: url', tables and lists flattened, entities decoded, no head/style", () => {
  const html = mail.layout("Title & co", `<p>Dear A,</p><p>Line<br>two</p>${mail.button("http://x/y?a=1&b=2", "Approve all")}${mail.table(["Item", "Qty"], [["Sand", 5]])}<ul><li>one</li></ul>`);
  const text = mail.htmlToText(html);
  assert.doesNotMatch(text, /<|@media|font-family/);
  assert.match(text, /^Title & co/);
  assert.match(text, /Dear A,\nLine\ntwo/);
  assert.match(text, /Approve all: http:\/\/x\/y\?a=1&b=2/);
  assert.match(text, /Sand 5/);
  assert.doesNotMatch(text, /Item: Sand/, "the phone-only cell labels are dropped");
  assert.match(text, /• one/);
  assert.doesNotMatch(text, /\n\n\n/, "no runs of blank lines");
});

test("layout, button, table, lbl and esc escape what they show", () => {
  assert.equal(mail.esc(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
  assert.equal(mail.esc(null), "");
  assert.equal(mail.esc(5), "5");
  const l = mail.layout("<b>T</b>", "<p>inner</p>");
  assert.match(l, /<title>&lt;b&gt;T&lt;\/b&gt;<\/title>/);
  assert.match(l, /<p>inner<\/p>/, "inner HTML is not escaped");
  assert.match(l, /<meta name="viewport"/);
  assert.match(mail.button(`http://x/"y`, "<Go>"), /href="http:\/\/x\/&quot;y"[^>]*>&lt;Go&gt;<\/a>/);
  const t = mail.table(["A", "B", ""], [["<i>raw</i>", 3, "z"]]);
  assert.match(t, /<th[^>]*>A<\/th><th[^>]*>B<\/th>/);
  assert.match(t, /<td[^>]*><span class="mr-lbl"[^>]*>A: <\/span><i>raw<\/i><\/td>/, "cells are HTML (callers escape), labelled for phones");
  assert.match(t, /<td[^>]*>z<\/td>/, "no label for an empty heading");
  assert.equal(mail.APP_URL, "http://localhost:3999");
});
