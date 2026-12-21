// Shared setup for unit tests. Import it FIRST in every test file:  import { ... } from "./_setup";
// It points the app at a fresh, empty database in a temp folder (seeded with the demo companies and users on
// first use) and turns real email off, so a test can never touch data/mr.db or send mail.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "mr-unit-"));
process.env.MR_DATA_DIR = TEST_DIR;
process.env.MR_DB_FILE = path.join(TEST_DIR, "unit.db");
process.env.SMTP_HOST = "";
process.env.MR_MAIL_TEST_TO = "";
process.env.APP_URL = "http://localhost:3999";
process.on("exit", () => { try { fs.rmSync(TEST_DIR, { recursive: true, force: true }); } catch {} });

/** Fresh database file: every later call to db() starts again from the seed. */
export async function freshDb(name = `db-${Date.now()}-${Math.random().toString(36).slice(2)}`) {
  const { resetDb } = await import("../../lib/db");
  resetDb();
  process.env.MR_DB_FILE = path.join(TEST_DIR, `${name}.db`);
}

/** Signed-in context for a seeded user, as the app builds it. Default company: Madar Alwadi. */
export async function helpers() {
  const { val } = await import("../../lib/db");
  const q = await import("../../lib/queries");
  const { daysFromToday } = await import("../../lib/time");
  const company = (name: string) => Number(val("SELECT id FROM companies WHERE name=?", name));
  const madar = company("Madar Alwadi");
  const uid = (email: string) => Number(val("SELECT id FROM users WHERE email=?", email));
  const ctx = (email: string, cid = madar): import("../../lib/queries").Ctx => ({ cid, who: q.loadWho(uid(email), cid)! });
  const site = (code: string, cid = madar) => Number(val("SELECT id FROM mr_sites WHERE company_id=? AND code=?", cid, code));
  const item = (name: string, cid = madar) => Number(val("SELECT id FROM mr_items WHERE company_id=? AND name=?", cid, name));
  const header = (o: Record<string, unknown> = {}) => ({ site_id: site("JVC"), type: "material", required_by: `${daysFromToday(3)}T09:00`, delivery_location: "Gate 2", ...o });
  return {
    company, madar, uid, ctx, site, item, header,
    TEST: "shahariyaschatheri10@gmail.com",
    test: () => ctx("shahariyaschatheri10@gmail.com"),
    eng: () => ctx("engineer@demo.local"),
    store: () => ctx("store@demo.local"),
    coord: () => ctx("coordinator@demo.local"),
    buyer: () => ctx("purchase@demo.local"),
    acc: () => ctx("accounts@demo.local"),
  };
}

/**
 * Assert that fn throws the app's rule error (MrError) with a message matching re. Always `await refuses(...)`.
 * The class is matched by identity OR by name: a file that imports lib statically can end up with a second copy
 * of the class from this helper's dynamic import, and that must not turn a real refusal into a failure.
 */
export async function refuses(fn: () => unknown, re: RegExp) {
  const { MrError } = await import("../../lib/queries");
  const assert = (await import("node:assert/strict")).default;
  assert.throws(fn as () => void, (e: unknown) =>
    (e instanceof MrError || (e instanceof Error && e.constructor?.name === "MrError")) && re.test((e as Error).message));
}
