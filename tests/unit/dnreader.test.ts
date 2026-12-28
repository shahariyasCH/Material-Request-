// lib/dnreader.ts has no text-parsing helpers of its own: Claude reads the photo and returns structured JSON.
// What is testable offline: when the reader counts as set up, and the clean-up applied to Claude's answer.
// The SDK's parse() is replaced by a stub, and the base URL points at a closed local port, so nothing leaves the machine.
import { TEST_DIR } from "./_setup";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { dnReaderReady, readDeliveryNote, type DnReading, type PoLineForReading } from "../../lib/dnreader";

const KEYS = ["MR_DN_READER", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "HOME", "USERPROFILE", "ANTHROPIC_BASE_URL"];
let saved: Record<string, string | undefined> = {};
const home = path.join(TEST_DIR, "home");
fs.mkdirSync(home, { recursive: true });

const proto = Object.getPrototypeOf(new Anthropic({ apiKey: "x", baseURL: "http://127.0.0.1:9" }).beta.messages);
const realParse = proto.parse;
let calls: any[] = [];
let answer: () => unknown = () => { throw new Error("no stub answer set"); };

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9"; // any call that slipped past the stub fails locally
  calls = [];
  proto.parse = async function (body: unknown) { calls.push(body); return answer(); };
});
afterEach(() => {
  proto.parse = realParse;
  for (const k of KEYS) (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]));
  fs.rmSync(path.join(home, ".config"), { recursive: true, force: true });
});

test("dnReaderReady: off without any credentials", () => {
  assert.equal(dnReaderReady(), false);
});

test("dnReaderReady: on with an API key, auth token or profile", () => {
  process.env.ANTHROPIC_API_KEY = "k";
  assert.equal(dnReaderReady(), true);
  delete process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_AUTH_TOKEN = "t";
  assert.equal(dnReaderReady(), true);
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  process.env.ANTHROPIC_PROFILE = "p";
  assert.equal(dnReaderReady(), true);
});

test("dnReaderReady: on with an `ant auth login` config folder in the home directory", () => {
  fs.mkdirSync(path.join(home, ".config", "anthropic"), { recursive: true });
  assert.equal(dnReaderReady(), true);
});

test("dnReaderReady: MR_DN_READER=0 turns it off even with a key", () => {
  process.env.ANTHROPIC_API_KEY = "k";
  process.env.MR_DN_READER = "0";
  assert.equal(dnReaderReady(), false);
  process.env.MR_DN_READER = "1";
  assert.equal(dnReaderReady(), true);
});

const po = { number: "LPO-0007", supplier: "Al Noor" };
const lines: PoLineForReading[] = [
  { id: 11, description: "Cement OPC 50kg", unit: "bag", qty_left: 40 },
  { id: 12, description: "Steel rebar 12mm", unit: "ton", qty_left: 2.5 },
];
const img = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
const reading = (o: Partial<DnReading> = {}): DnReading => ({ readable: true, dn_ref: "DN-55", lines: [], unmatched: [], notes: null, ...o });
const line = (o: Partial<DnReading["lines"][number]>) => ({ po_line_id: 11, qty_delivered: 1, qty_rejected: null, reject_reason: null, batch_date: null, expiry_date: null, ...o });

test("readDeliveryNote: not set up → friendly message, no API call", async () => {
  const r = await readDeliveryNote(img, "image/jpeg", po, lines);
  assert.deepEqual(r, { ok: false, message: "Reading photos is not set up on this server (no Claude API key)." });
  assert.equal(calls.length, 0);
});

test("readDeliveryNote: sends the photo and the open PO lines; keeps only known lines with qty >= 0; bad dates become null", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  answer = () => ({
    stop_reason: "end_turn",
    parsed_output: reading({
      lines: [
        line({ po_line_id: 11, qty_delivered: 40, batch_date: "2026-11-02", expiry_date: "02/11/2027" }),
        line({ po_line_id: 12, qty_delivered: 0, expiry_date: "2027-1-5" }),
        line({ po_line_id: 99, qty_delivered: 5 }), // not on this PO
        line({ po_line_id: 12, qty_delivered: -1 }), // nonsense
      ],
      unmatched: ["Sand 20kg"],
    }),
  });
  const r = await readDeliveryNote(img, "image/png", po, lines);
  assert.equal(calls.length, 1);
  const body = calls[0];
  assert.equal(body.model, "claude-opus-5-5");
  const [image, text] = body.messages[0].content;
  assert.deepEqual(image.source, { type: "base64", media_type: "image/png", data: img.toString("base64") });
  assert.match(text.text, /purchase order LPO-0007 from Al Noor/);
  assert.match(text.text, /- po_line_id 11: Cement OPC 50kg — 40 bag still to come/);
  assert.match(text.text, /- po_line_id 12: Steel rebar 12mm — 2\.5 ton still to come/);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.reading.lines.map((l) => [l.po_line_id, l.qty_delivered, l.batch_date, l.expiry_date]),
    [[11, 40, "2026-11-02", null], [12, 0, null, null]]);
  assert.deepEqual(r.reading.unmatched, ["Sand 20kg"]);
  assert.equal(r.reading.dn_ref, "DN-55");
});

test("readDeliveryNote: refusal, cut-short and empty answers give a fill-by-hand message", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  answer = () => ({ stop_reason: "refusal", parsed_output: null });
  assert.deepEqual(await readDeliveryNote(img, "image/jpeg", po, lines), { ok: false, message: "The photo could not be read. Fill in the form by hand." });
  answer = () => ({ stop_reason: "max_tokens", parsed_output: reading() });
  assert.match((await readDeliveryNote(img, "image/jpeg", po, lines) as { message: string }).message, /cut short/);
  answer = () => ({ stop_reason: "end_turn", parsed_output: null });
  assert.match((await readDeliveryNote(img, "image/jpeg", po, lines) as { message: string }).message, /cut short/);
});

test("readDeliveryNote: API errors become messages; other errors are thrown", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  const err = (C: Function, extra: object = {}) => Object.assign(Object.create(C.prototype), { message: "x" }, extra);
  const msg = async () => ((await readDeliveryNote(img, "image/jpeg", po, lines)) as { ok: false; message: string });
  answer = () => { throw err(Anthropic.AuthenticationError); };
  assert.match((await msg()).message, /API key on the server was refused/);
  answer = () => { throw err(Anthropic.RateLimitError); };
  assert.match((await msg()).message, /Too many photos/);
  answer = () => { throw err(Anthropic.APIConnectionError); };
  assert.match((await msg()).message, /Could not reach the photo reader/);
  answer = () => { throw err(Anthropic.APIError, { status: 529 }); };
  assert.equal((await msg()).message, "The photo reader failed (529). Fill in the form by hand.");
  answer = () => { throw new TypeError("bug"); };
  await assert.rejects(async () => await readDeliveryNote(img, "image/jpeg", po, lines), TypeError);
});
