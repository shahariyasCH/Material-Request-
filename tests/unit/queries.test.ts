import { freshDb, helpers, refuses } from "./_setup";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { all, run, val, setupCompany } from "../../lib/db";
import * as q from "../../lib/queries";
import * as mr from "../../lib/mr";
import { ROLE_PAGES } from "../../lib/shared";

let H: Awaited<ReturnType<typeof helpers>>;
let mankhool = 0, taj = 0, JVC = 0, AYL = 0;
before(async () => {
  H = await helpers();
  mankhool = await H.company("AL MANKHOOL");
  taj = await H.company("TAJ ALSULTAN");
  JVC = await H.site("JVC");
  AYL = await H.site("AYL");
});

/** A Who built by hand, for the pure permission helpers. */
const who = (o: Partial<q.Who> = {}, ...roles: (string | [string, number | null])[]): q.Who => ({
  id: 999, name: "X", email: "x@x", isAdmin: false, pages: [],
  roles: roles.map((r) => (Array.isArray(r) ? { role: r[0], site_id: r[1] } : { role: r, site_id: null })),
  ...o,
});
const admin = who({ isAdmin: true });
const nobody = who();

/** A request with the given line statuses, written straight to the table (stays a draft unless submitted). */
async function draft(ctx?: q.Ctx, lines = 1, o: Record<string, unknown> = {}) {
  ctx ??= await H.eng();
  return (await mr.saveDraft(ctx, null, H.header(o), Array.from({ length: lines }, (_, i) => ({ description: `Sand ${i + 1}`, unit: "bag", qty: 2, est_price: 3 })))).id!;
}
async function submitted(ctx?: q.Ctx, lines = 1, o: Record<string, unknown> = {}) {
  ctx ??= await H.eng();
  const id = await draft(ctx, lines, o);
  await mr.submitRequest(ctx, id);
  return id;
}
/** Submitted and stock-checked as not in stock: every line waits for the one approval (new flow: stock check first). */
async function pendingReq(ctx?: q.Ctx, lines = 1, o: Record<string, unknown> = {}) {
  const id = await submitted(ctx, lines, o);
  for (const l of await q.getLines(id)) await mr.stockCheck(await H.store(), l.id, { result: "buy" });
  return id;
}

// ---------- MrError / fail ----------
test("MrError: fail throws an MrError (an Error) with the message", async () => {
  assert.throws(() => q.fail("No way."), (e: unknown) => e instanceof q.MrError && e instanceof Error && (e as Error).message === "No way.");
  await refuses(() => q.fail("Rule broken"), /Rule broken/);
  assert.ok(!(new Error("x") instanceof q.MrError));
});

// ---------- loadWho ----------
test("loadWho: the Test admin has its two roles and pages in Madar", async () => {
  const w = (await q.loadWho(await H.uid(H.TEST), H.madar))!;
  assert.equal(w.name, "Test");
  assert.equal(w.email, H.TEST);
  assert.equal(w.isAdmin, true);
  assert.deepEqual(w.roles.map((r) => r.role).sort(), ["request_approver", "settings"]);
  assert.deepEqual([...w.pages].sort(), [...new Set([...ROLE_PAGES.request_approver, ...ROLE_PAGES.settings])].sort());
});

test("loadWho: roles are per company; pages are per user (same in every company)", async () => {
  const cid = (await run("INSERT INTO companies (name) VALUES ('Empty Co')")).id;
  const store = await H.uid("store@demo.local");
  assert.deepEqual((await q.loadWho(store, mankhool))!.roles, [{ role: "store_keeper", site_id: null }]);
  const elsewhere = (await q.loadWho(store, cid))!;
  assert.deepEqual(elsewhere.roles, []);
  assert.deepEqual([...elsewhere.pages].sort(), [...ROLE_PAGES.store_keeper, "new_request"].sort());
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", taj, store, "reports", null, "x");
  assert.deepEqual((await q.loadWho(store, taj))!.roles.map((r) => r.role).sort(), ["reports", "store_keeper"]);
  assert.deepEqual((await q.loadWho(store, H.madar))!.roles.map((r) => r.role), ["store_keeper"]);
});

test("loadWho: engineer has no roles, only the Raise requests page, not admin", async () => {
  const w = (await q.loadWho(await H.uid("engineer@demo.local"), H.madar))!;
  assert.deepEqual(w.roles, []);
  assert.deepEqual(w.pages, ["new_request"]);
  assert.equal(w.isAdmin, false);
});

test("loadWho: unknown or inactive user is null", async () => {
  assert.equal(await q.loadWho(-1, H.madar), null);
  const id = (await run("INSERT INTO users (name, email, password_hash, active, created_at) VALUES ('Gone', 'gone@x.local', 'x', 0, 'x')")).id;
  assert.equal(await q.loadWho(id, H.madar), null);
});

test("loadWho: site-limited store keeper role carries the site id", async () => {
  const id = (await run("INSERT INTO users (name, email, password_hash, created_at) VALUES ('SK JVC', 'skjvc@x.local', 'x', 'x')")).id;
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, id, "store_keeper", JVC, "x");
  assert.deepEqual((await q.loadWho(id, H.madar))!.roles, [{ role: "store_keeper", site_id: JVC }]);
});

// ---------- settings ----------
test("getSettings / setting: company values, default when missing, null stored as ''", async () => {
  assert.equal((await q.getSettings(H.madar)).vat_rate, "5");
  assert.equal(await q.setting(H.madar, "stale_days"), "7");
  assert.equal(await q.setting(H.madar, "no_such_key"), "");
  assert.equal(await q.setting(H.madar, "no_such_key", "dflt"), "dflt");
  await run("INSERT INTO mr_settings (company_id, name, value) VALUES (?, 'nullish', NULL)", H.madar);
  assert.equal((await q.getSettings(H.madar)).nullish, "");
  assert.equal(await q.setting(H.madar, "nullish", "dflt"), "dflt", "NULL value falls back to the default");
  assert.equal((await q.getSettings(-1)).vat_rate, undefined);
});

// ---------- pure permission helpers ----------
test("has / hasAnyRole", () => {
  assert.equal(q.has(who({}, "coordinator"), "coordinator"), true);
  assert.equal(q.has(who({}, "coordinator"), "accounts"), false);
  assert.equal(q.hasAnyRole(nobody), false);
  assert.equal(q.hasAnyRole(who({}, "accounts")), true);
  assert.equal(q.hasAnyRole(admin), false, "admin without roles has no role");
});

test("seesAll: admin, coordinator, request approver", () => {
  assert.equal(q.seesAll(admin), true);
  assert.equal(q.seesAll(who({}, "coordinator")), true);
  assert.equal(q.seesAll(who({}, "request_approver")), true);
  for (const r of ["purchase_approver", "store_keeper", "accounts", "settings", "reports"]) assert.equal(q.seesAll(who({}, r)), false, r);
});

test("canManage: admin or coordinator only", () => {
  assert.equal(q.canManage(admin), true);
  assert.equal(q.canManage(who({}, "coordinator")), true);
  for (const r of ["request_approver", "purchase_approver", "store_keeper", "accounts", "settings", "reports"]) assert.equal(q.canManage(who({}, r)), false, r);
});

test("keepsSite: managers anywhere; store keeper of that site or of all sites", () => {
  assert.equal(q.keepsSite(admin, JVC), true);
  assert.equal(q.keepsSite(who({}, "coordinator"), JVC), true);
  assert.equal(q.keepsSite(who({}, "store_keeper"), JVC), true);
  assert.equal(q.keepsSite(who({}, ["store_keeper", JVC]), JVC), true);
  assert.equal(q.keepsSite(who({}, ["store_keeper", JVC]), AYL), false);
  assert.equal(q.keepsSite(who({}, ["request_approver", null]), JVC), false);
  assert.equal(q.keepsSite(nobody, JVC), false);
});

test("keepsSite / isStoreKeeper: the Receiving or Issue to Site page counts as store work, unless limited to other stores", () => {
  for (const page of ["receiving", "issue"]) {
    const p = who({ pages: [page] });
    assert.equal(q.keepsSite(p, JVC), true, page);
    assert.equal(q.keepsSite(p, AYL), true, page);
    assert.equal(q.isStoreKeeper(p), true, page);
  }
  assert.equal(q.keepsSite(who({ pages: ["stock", "pos"] }), JVC), false, "other pages are not store work");
  assert.equal(q.isStoreKeeper(who({ pages: ["stock"] })), false);
  const ayl = who({ pages: ["receiving"] }, ["store_keeper", AYL]);
  assert.equal(q.keepsSite(ayl, AYL), true);
  assert.equal(q.keepsSite(ayl, JVC), false, "a store keeper of one store stays on that store");
});

test("removeRole: the pages the role ticked are unticked, except those another role still needs", async () => {
  const eng = await H.uid("engineer@demo.local");
  const pages = async () => (await all<{ page: string }>("SELECT page FROM user_pages WHERE user_id=? ORDER BY page", eng)).map((p) => p.page);
  await run("DELETE FROM user_pages WHERE user_id=?", eng);
  await mr.addRole(await H.test(), eng, "store_keeper", JVC);
  assert.deepEqual(await pages(), [...ROLE_PAGES.store_keeper].sort());
  await mr.addRole(await H.test(), eng, "coordinator");
  const sk = Number(await val("SELECT id FROM mr_roles WHERE user_id=? AND role='store_keeper'", eng));
  const r = await mr.removeRole(await H.test(), sk);
  const coord = new Set(ROLE_PAGES.coordinator);
  assert.deepEqual(await pages(), [...new Set([...ROLE_PAGES.store_keeper, ...ROLE_PAGES.coordinator])].filter((p) => coord.has(p)).sort(), "only what the coordinator role needs is left");
  const gone = ROLE_PAGES.store_keeper.filter((p) => !coord.has(p));
  if (gone.length) assert.match(r.notice!, /Pages unticked:/);
  await mr.removeRole(await H.test(), Number(await val("SELECT id FROM mr_roles WHERE user_id=? AND role='coordinator'", eng)));
  assert.deepEqual(await pages(), []);
  const reload = (await q.loadWho(eng, H.madar))!;
  assert.equal(q.keepsSite(reload, JVC), false, "no store work left");
});

test("isStoreKeeper: any store keeper role, site-limited or not; admin alone is not", () => {
  assert.equal(q.isStoreKeeper(who({}, ["store_keeper", JVC])), true);
  assert.equal(q.isStoreKeeper(who({}, "store_keeper")), true);
  assert.equal(q.isStoreKeeper(admin), false);
  assert.equal(q.isStoreKeeper(who({}, "coordinator")), false);
});

test("poCanEdit: managers, request approvers, purchase approvers", () => {
  assert.equal(q.poCanEdit(admin), true);
  for (const r of ["coordinator", "request_approver", "purchase_approver"]) assert.equal(q.poCanEdit(who({}, r)), true, r);
  for (const r of ["store_keeper", "accounts", "settings", "reports"]) assert.equal(q.poCanEdit(who({}, r)), false, r);
});

test("canSeePos: admin or anyone with any role", () => {
  assert.equal(q.canSeePos(admin), true);
  assert.equal(q.canSeePos(who({}, "accounts")), true);
  assert.equal(q.canSeePos(nobody), false);
  assert.equal(q.canSeePos(who({ pages: ["pos"] })), false, "ticked page alone does not give POs (role needed)");
});

test("canPage: admin opens everything; others only ticked pages", () => {
  assert.equal(q.canPage(admin, "anything"), true);
  assert.equal(q.canPage(who({ pages: ["stock"] }), "stock"), true);
  assert.equal(q.canPage(who({ pages: ["stock"] }), "reports"), false);
  assert.equal(q.canPage(who({ pages: undefined as unknown as string[] }), "stock"), false, "missing pages list is safe");
  assert.match(q.NO_PAGE, /^\/requests\?err=/);
});

test("canReports: seesAll, the reports role, or the reports page", () => {
  assert.equal(q.canReports(admin), true);
  assert.equal(q.canReports(who({}, "coordinator")), true);
  assert.equal(q.canReports(who({}, "request_approver")), true);
  assert.equal(q.canReports(who({}, "reports")), true);
  assert.equal(q.canReports(who({ pages: ["reports"] })), true);
  assert.equal(q.canReports(who({ pages: ["stock"] }, "store_keeper", "purchase_approver", "accounts")), false);
});

test("canSettings: admin, the settings role, or the settings page", () => {
  assert.equal(q.canSettings(admin), true);
  assert.equal(q.canSettings(who({}, "settings")), true);
  assert.equal(q.canSettings(who({ pages: ["settings"] })), true);
  assert.equal(q.canSettings(who({}, "coordinator", "request_approver")), false);
});

test("canApproveRequests: only the request approver role (not admin by itself)", () => {
  assert.equal(q.canApproveRequests(who({}, "request_approver")), true);
  assert.equal(q.canApproveRequests(admin), false);
  assert.equal(q.canApproveRequests(who({}, "coordinator", "purchase_approver")), false);
});

test("canLogPayment: admin or accounts", () => {
  assert.equal(q.canLogPayment(admin), true);
  assert.equal(q.canLogPayment(who({}, "accounts")), true);
  assert.equal(q.canLogPayment(who({}, "coordinator", "purchase_approver")), false);
});

test("canAccounts: admin, the accounts role, or the Accounts page ticked", () => {
  assert.equal(q.canAccounts(admin), true);
  assert.equal(q.canAccounts(who({}, "accounts")), true);
  assert.equal(q.canAccounts(who({ pages: ["accounts"] })), true);
  assert.equal(q.canAccounts(who({ pages: ["pos", "reports"] }, "coordinator", "purchase_approver", "request_approver")), false);
  assert.equal(q.canAccounts(nobody), false);
});

test("canUploadProforma: whoever raises LPOs or pays them", () => {
  for (const w of [admin, who({}, "coordinator"), who({}, "request_approver"), who({}, "purchase_approver"), who({}, "accounts")]) {
    assert.equal(q.canUploadProforma(w), true, JSON.stringify(w.roles));
  }
  for (const w of [nobody, who({}, "store_keeper"), who({}, "reports"), who({ pages: ["accounts"] })]) {
    assert.equal(q.canUploadProforma(w), false, JSON.stringify(w));
  }
});

test("canSeeSuppliers: PO editors, report viewers, settings people", () => {
  assert.equal(q.canSeeSuppliers(who({}, "purchase_approver")), true);
  assert.equal(q.canSeeSuppliers(who({}, "reports")), true);
  assert.equal(q.canSeeSuppliers(who({}, "settings")), true);
  assert.equal(q.canSeeSuppliers(who({}, "store_keeper", "accounts")), false);
  assert.equal(q.canSeeSuppliers(nobody), false);
});

test("canSeeRequest: own drafts only; submitted ones for approvers, buyers, reports, and that site's store keeper", () => {
  const me = who({ id: 5 });
  const dr = { requested_by: 5, site_id: JVC, is_draft: 1 };
  const other = { requested_by: 6, site_id: JVC, is_draft: 0 };
  const otherDraft = { ...other, is_draft: 1 };
  assert.equal(q.canSeeRequest(me, dr), true);
  assert.equal(q.canSeeRequest(admin, otherDraft), true);
  assert.equal(q.canSeeRequest(who({}, "coordinator"), otherDraft), false);
  assert.equal(q.canSeeRequest(me, other), false);
  for (const r of ["coordinator", "request_approver", "purchase_approver"]) assert.equal(q.canSeeRequest(who({}, r), other), true, r);
  assert.equal(q.canSeeRequest(who({ pages: ["reports"] }), other), true);
  assert.equal(q.canSeeRequest(who({}, "store_keeper"), other), true);
  assert.equal(q.canSeeRequest(who({}, ["store_keeper", JVC]), other), true);
  assert.equal(q.canSeeRequest(who({}, ["store_keeper", AYL]), other), false);
  assert.equal(q.canSeeRequest(who({}, "accounts", "settings"), other), false);
  // Receiving / Issue to Site ticked: store work, so they open the requests they issue to
  assert.equal(q.canSeeRequest(who({ pages: ["issue"] }), other), true);
  assert.equal(q.canSeeRequest(who({ pages: ["receiving"] }), other), true);
  assert.equal(q.canSeeRequest(who({ pages: ["issue"] }), otherDraft), false, "never someone else's draft");
  assert.equal(q.canSeeRequest(who({ pages: ["stock"] }), other), false);
});

// ---------- canDecidePo / purchase approver fallback ----------
test("canDecidePo: purchase approver decides; request approvers only when the company has no purchase approver", async () => {
  const ra = who({}, "request_approver");
  const pa = who({}, "purchase_approver");
  assert.equal(await q.companyHasPurchaseApprover(H.madar), true);
  assert.equal(await q.canDecidePo(H.madar, pa), true);
  assert.equal(await q.canDecidePo(H.madar, ra), false);
  assert.equal(await q.canDecidePo(H.madar, admin), false, "admin alone does not decide POs");
  const cid = (await run("INSERT INTO companies (name) VALUES ('No Buyer Co')")).id;
  await setupCompany(cid);
  assert.equal(await q.companyHasPurchaseApprover(cid), false);
  assert.equal(await q.canDecidePo(cid, ra), true);
  assert.equal(await q.canDecidePo(cid, pa), true);
  assert.equal(await q.canDecidePo(cid, who({}, "coordinator")), false);
});

// ---------- tool limit ----------
test("toolLimit / mayApproveRequest: tool requests at or over the limit need the PO decider; rejected lines don't count", async () => {
  const ra = who({}, "request_approver");
  const pa = who({}, "purchase_approver");
  const lines = [{ qty: 2, est_price: 250 }, { qty: 1, est_price: 1000, status: "rejected" }];
  assert.deepEqual(await q.toolLimit(H.madar, { type: "tool" }, lines), { needs: false, threshold: 0, value: 500 }, "threshold 0 = off");
  await run("UPDATE mr_settings SET value='500' WHERE company_id=? AND name='tool_approval_threshold'", H.madar);
  try {
    assert.equal((await q.toolLimit(H.madar, { type: "tool" }, lines)).needs, true, "at the limit counts");
    assert.equal((await q.toolLimit(H.madar, { type: "tool" }, [{ qty: 1, est_price: 499.99 }])).needs, false);
    assert.equal((await q.toolLimit(H.madar, { type: "material" }, lines)).needs, false, "materials never");
    assert.equal(await q.mayApproveRequest(H.madar, ra, { type: "tool" }, lines), false);
    assert.equal(await q.mayApproveRequest(H.madar, pa, { type: "tool" }, lines), true);
    assert.equal(await q.mayApproveRequest(H.madar, ra, { type: "material" }, lines), true);
    assert.equal(await q.mayApproveRequest(H.madar, pa, { type: "material" }, lines), false);
  } finally {
    await run("UPDATE mr_settings SET value='0' WHERE company_id=? AND name='tool_approval_threshold'", H.madar);
  }
  await run("UPDATE mr_settings SET value='abc' WHERE company_id=? AND name='tool_approval_threshold'", taj);
  assert.equal((await q.toolLimit(taj, { type: "tool" }, lines)).threshold, 0, "garbage threshold = off");
});

// ---------- requestStatus ----------
test("requestStatus: draft and closed win over line statuses", () => {
  assert.equal(q.requestStatus({ is_draft: 1, closed_at: "x" }, [{ status: "issued" }]), "draft");
  assert.equal(q.requestStatus({ is_draft: 0, closed_at: "2026-01-01" }, [{ status: "pending_approval" }]), "closed");
});

test("requestStatus: all rejected → rejected; all cancelled or a mix → cancelled", () => {
  const r = { is_draft: 0 };
  assert.equal(q.requestStatus(r, [{ status: "rejected" }, { status: "rejected" }]), "rejected");
  assert.equal(q.requestStatus(r, [{ status: "cancelled" }]), "cancelled");
  assert.equal(q.requestStatus(r, [{ status: "rejected" }, { status: "cancelled" }]), "cancelled");
});

test("requestStatus: every line final with something issued/returned → ready_to_close", () => {
  const r = { is_draft: 0 };
  assert.equal(q.requestStatus(r, [{ status: "issued" }]), "ready_to_close");
  assert.equal(q.requestStatus(r, [{ status: "returned" }, { status: "rejected" }]), "ready_to_close");
  assert.equal(q.requestStatus(r, [{ status: "issued" }, { status: "cancelled" }, { status: "returned" }]), "ready_to_close");
});

test("requestStatus: submitted request with no lines → ready_to_close (questionable but actual)", () => {
  // QUESTION: a submitted request can't have zero lines (submit refuses), so this is unreachable in practice.
  assert.equal(q.requestStatus({ is_draft: 0 }, []), "ready_to_close");
});

test("requestStatus: a single open line gives its own status", () => {
  for (const s of ["pending_approval", "approved_stock_check", "to_buy", "po_raised", "partially_delivered", "delivered", "in_stock", "tools_out"]) {
    assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: s }]), s);
    assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: s }, { status: "issued" }, { status: "rejected" }]), s, `${s} with finals`);
  }
});

test("requestStatus: the least advanced open line sets it, for every pair of open statuses (stock check before approval)", () => {
  const order = ["approved_stock_check", "pending_approval", "to_buy", "po_raised", "partially_delivered", "delivered", "tools_out"];
  for (let i = 0; i < order.length; i++) {
    for (let j = 0; j < order.length; j++) {
      const want = order[Math.min(i, j)];
      assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: order[i] }, { status: order[j] }]), want, `${order[i]}+${order[j]}`);
    }
  }
});

test("requestStatus: delivered and in_stock rank the same; the first one listed wins the tie", () => {
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "delivered" }, { status: "in_stock" }]), "delivered");
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "in_stock" }, { status: "delivered" }]), "in_stock");
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "in_stock" }, { status: "to_buy" }]), "to_buy");
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "in_stock" }, { status: "tools_out" }]), "in_stock");
});

test("requestStatus: an unknown line status ranks last", () => {
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "weird" }, { status: "tools_out" }]), "tools_out");
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "weird" }]), "weird");
});

test("FINAL_LINE / COMMITTED_LINE / CLOSE_IN_STORE lists", () => {
  assert.deepEqual(q.FINAL_LINE, ["issued", "returned", "kept_in_store", "rejected", "cancelled"]);
  for (const s of ["po_raised", "partially_delivered", "delivered", "issued", "tools_out", "returned", "kept_in_store"]) assert.ok(q.COMMITTED_LINE.includes(s), s);
  for (const s of ["to_buy", "in_stock", "pending_approval", "approved_stock_check", "rejected"]) assert.ok(!q.COMMITTED_LINE.includes(s), s);
  assert.deepEqual(q.CLOSE_IN_STORE, ["in_stock", "delivered"]);
});

test("requestStatus: kept in store is final (with issued lines → ready to close)", () => {
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "kept_in_store" }]), "ready_to_close");
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "kept_in_store" }, { status: "issued" }, { status: "rejected" }]), "ready_to_close");
  assert.equal(q.requestStatus({ is_draft: 0 }, [{ status: "kept_in_store" }, { status: "to_buy" }]), "to_buy");
});

// ---------- closable ----------
test("closable: every line final or waiting in the store (in stock / delivered); issuing to site is optional", () => {
  const open = { is_draft: 0, closed_at: null, cancelled_at: null };
  const C = (lines: string[], req: Record<string, unknown> = open) => q.closable(req, lines.map((status) => ({ status })));
  assert.equal(C(["issued"]), true);
  assert.equal(C(["in_stock"]), true, "never issued: can still close, it stays in the store");
  assert.equal(C(["delivered"]), true);
  assert.equal(C(["in_stock", "delivered", "issued", "returned", "kept_in_store", "rejected", "cancelled"]), true);
  assert.equal(C(["rejected", "in_stock"]), true);
  for (const s of ["draft", "approved_stock_check", "pending_approval", "to_buy", "po_raised", "partially_delivered", "tools_out", "weird"]) {
    assert.equal(C(["issued", s]), false, s);
  }
  // Nothing to close: all rejected / cancelled, no lines, a draft, already closed or cancelled.
  assert.equal(C(["rejected"]), false);
  assert.equal(C(["rejected", "cancelled"]), false);
  assert.equal(C([]), false);
  assert.equal(C(["issued"], { ...open, is_draft: 1 }), false);
  assert.equal(C(["issued"], { ...open, closed_at: "2026-01-01 00:00" }), false);
  assert.equal(C(["in_stock"], { ...open, cancelled_at: "2026-01-01 00:00" }), false);
});

// ---------- requestProgress ----------
test("requestProgress: steps of the new flow; buying steps only when something is bought", () => {
  const keys = (p: ReturnType<typeof q.requestProgress>) => p!.steps.map((s) => s.key);
  const bought = q.requestProgress("to_buy", { bought: true, poWaiting: false })!;
  assert.deepEqual(keys(bought), ["submit", "stock", "approve", "buy", "pay", "receive", "issue", "close"]);
  assert.deepEqual(bought.steps.map((s) => s.label), ["Submitted", "Stock checked", "Approved to buy", "LPO sent to supplier", "Paid", "Received", "Issued to site (stock out)", "Closed"]);
  const fromStock = q.requestProgress("in_stock", { bought: false, poWaiting: false })!;
  assert.deepEqual(keys(fromStock), ["submit", "stock", "issue", "close"], "all from stock: no approval, LPO, payment or delivery");
  assert.equal(fromStock.steps[fromStock.at].key, "issue");
  assert.equal(fromStock.next, "Issue to site (takes it out of stock)");
});

test("requestProgress: where each status sits (po_raised → buy / pay / receive by poWaiting and unpaid)", () => {
  const at = (status: string, o: { bought: boolean; poWaiting: boolean; unpaid?: boolean } = { bought: true, poWaiting: false }) => {
    const p = q.requestProgress(status, o)!;
    return p.at === p.steps.length ? "done" : p.steps[p.at].key;
  };
  assert.equal(at("draft"), "submit");
  assert.equal(at("approved_stock_check"), "stock");
  assert.equal(at("pending_approval"), "approve");
  assert.equal(at("to_buy"), "buy");
  assert.equal(at("po_raised", { bought: true, poWaiting: true }), "buy", "LPO not sent yet");
  assert.equal(at("po_raised", { bought: true, poWaiting: true, unpaid: true }), "buy", "not sent wins over unpaid");
  assert.equal(at("po_raised", { bought: true, poWaiting: false, unpaid: true }), "pay", "sent, Accounts has not paid");
  assert.equal(at("po_raised", { bought: true, poWaiting: false, unpaid: false }), "receive", "paid: waiting for the delivery");
  assert.equal(at("po_raised", { bought: true, poWaiting: false }), "receive", "unpaid is optional");
  assert.equal(at("partially_delivered"), "receive");
  assert.equal(at("delivered"), "issue");
  assert.equal(at("in_stock"), "issue");
  assert.equal(at("tools_out"), "close");
  assert.equal(at("ready_to_close"), "close");
  assert.equal(at("closed"), "done");
  assert.equal(at("weird"), "submit");
  // Not bought: the stock check is followed straight by issue.
  assert.equal(at("approved_stock_check", { bought: false, poWaiting: false }), "stock");
  assert.equal(q.requestProgress("closed", { bought: false, poWaiting: false })!.at, 4);
  assert.equal(q.requestProgress("closed", { bought: true, poWaiting: false })!.next, "");
});

test("requestProgress: next-step text; null for rejected / cancelled", () => {
  const next = (status: string, o = { bought: true, poWaiting: false, unpaid: false }) => q.requestProgress(status, o)!.next;
  assert.equal(next("draft"), "Submit for stock check");
  assert.equal(next("approved_stock_check"), "Stock check");
  assert.equal(next("pending_approval"), "Approval to buy");
  assert.equal(next("to_buy"), "Raise LPO");
  assert.equal(next("po_raised", { bought: true, poWaiting: false, unpaid: true }), "Proforma invoice & payment");
  assert.equal(next("po_raised"), "Delivery");
  assert.equal(next("tools_out"), "Tool return");
  assert.equal(next("ready_to_close"), "Close request");
  assert.equal(q.requestProgress("rejected", { bought: true, poWaiting: false }), null);
  assert.equal(q.requestProgress("cancelled", { bought: false, poWaiting: false }), null);
});

// ---------- getRequest / getLines / getLine scoping ----------
test("getRequest: joins site and requester; another company's id is not found", async () => {
  const id = await draft(await H.eng(), 2, { notes: "scoped" });
  const r = (await q.getRequest(id, H.madar))!;
  assert.equal(r.site_code, "JVC");
  assert.equal(r.site_name, "JVC School Project");
  assert.equal(r.store_name, "JVC Store");
  assert.equal(r.requester_email, "engineer@demo.local");
  assert.equal(r.notes, "scoped");
  assert.equal(await q.getRequest(id, mankhool), undefined);
  assert.equal(await q.getRequest(-1, H.madar), undefined);
});

test("getLines: in line order with item name/unit (item matched or null)", async () => {
  const id = (await mr.saveDraft(await H.eng(), null, H.header(), [
    { description: "Sand", unit: "bag", qty: 1, est_price: 3 },
    { description: "Cement OPC 50kg", unit: "bag", qty: 4, est_price: 20 },
  ])).id!;
  await run("UPDATE mr_request_lines SET line_no = 3 - line_no WHERE request_id=?", id); // swap
  const ls = await q.getLines(id);
  assert.deepEqual(ls.map((l) => [l.line_no, l.description]), [[1, "Cement OPC 50kg"], [2, "Sand"]]);
  assert.equal(ls[0].item_name, "Cement OPC 50kg");
  assert.equal(ls[0].item_unit, "bag");
  assert.equal(ls[1].item_name, null);
  assert.deepEqual(await q.getLines(-1), []);
});

test("getLine: line with its request's site/company; another company's line is not found", async () => {
  const id = await draft();
  const l = (await q.getLines(id))[0];
  const g = (await q.getLine(l.id, H.madar))!;
  assert.equal(g.request_id, id);
  assert.equal(g.site_id, JVC);
  assert.equal(g.company_id, H.madar);
  assert.equal(g.is_draft, 1);
  assert.equal(g.req_type, "material");
  assert.equal(await q.getLine(l.id, mankhool), undefined);
});

test("requestRef: number when submitted, else Draft #id", () => {
  assert.equal(q.requestRef({ id: 7, number: null }), "Draft #7");
  assert.equal(q.requestRef({ id: 7 }), "Draft #7");
  assert.equal(q.requestRef({ id: 7, number: "MRF-JVC-2026-0001" }), "MRF-JVC-2026-0001");
});

// ---------- approvableRequests ----------
test("approvableRequests: request approver sees stock-checked requests with lines waiting to buy, oldest first; others see none", async () => {
  const a = await pendingReq();
  const b = await pendingReq();
  const d = await draft(); // drafts never
  const ids = (await q.approvableRequests(H.madar, (await H.test()).who)).map((r) => r.id);
  assert.ok(ids.includes(a) && ids.includes(b));
  assert.ok(!ids.includes(d));
  assert.ok(ids.indexOf(a) < ids.indexOf(b));
  const row = (await q.approvableRequests(H.madar, (await H.test()).who)).find((r) => r.id === a)!;
  assert.equal(row.site_name, "JVC School Project");
  assert.equal(row.requester_name, "Site Engineer (demo)");
  for (const c of [await H.eng(), await H.store(), await H.coord(), await H.acc(), await H.buyer()]) assert.deepEqual(await q.approvableRequests(H.madar, c.who), [], c.who.email);
  // Company scoped.
  assert.ok(!(await q.approvableRequests(mankhool, (await H.ctx(H.TEST, mankhool)).who)).some((r) => r.id === a));
});

test("approvableRequests: not before the stock check; nothing in stock to approve", async () => {
  const s = await submitted(); // waiting for the stock check
  assert.ok(!(await q.approvableRequests(H.madar, (await H.test()).who)).some((r) => r.id === s));
  await run("UPDATE mr_request_lines SET status='in_stock' WHERE request_id=?", s);
  assert.ok(!(await q.approvableRequests(H.madar, (await H.test()).who)).some((r) => r.id === s));
});

test("approvableRequests: once no line is pending, the request drops out", async () => {
  const a = await pendingReq();
  await run("UPDATE mr_request_lines SET status='to_buy' WHERE request_id=?", a);
  assert.ok(!(await q.approvableRequests(H.madar, (await H.test()).who)).some((r) => r.id === a));
});

test("approvableRequests: a tool request over the limit goes to the purchase approver instead", async () => {
  await run("UPDATE mr_settings SET value='5' WHERE company_id=? AND name='tool_approval_threshold'", H.madar);
  try {
    const t = await pendingReq(await H.eng(), 1, { type: "tool" }); // 2 x 3 = 6 AED >= 5
    assert.ok((await q.approvableRequests(H.madar, (await H.buyer()).who)).some((r) => r.id === t));
    assert.ok(!(await q.approvableRequests(H.madar, (await H.test()).who)).some((r) => r.id === t));
  } finally {
    await run("UPDATE mr_settings SET value='0' WHERE company_id=? AND name='tool_approval_threshold'", H.madar);
  }
});

// ---------- stock ----------
test("balance: sum of the ledger for an item at a store; 0 when none", async () => {
  assert.equal(await q.balance(await H.item("Cement OPC 50kg"), JVC), 120);
  assert.equal(await q.balance(await H.item("Cement OPC 50kg"), AYL), 0);
  assert.equal(await q.balance(await H.item("Plywood 18mm"), JVC), 0);
  const ply = await H.item("Plywood 18mm");
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, created_at) VALUES (?,?,?,?,?,?)", H.madar, ply, AYL, "in", 10.5, "x");
  await run("INSERT INTO mr_stock_ledger (company_id, item_id, site_id, movement, qty, created_at) VALUES (?,?,?,?,?,?)", H.madar, ply, AYL, "out", -3.25, "x");
  assert.equal(await q.balance(ply, AYL), 7.25);
  assert.equal(await q.balance(-1, -1), 0);
});

test("promised / freeStock: in-stock and pending lines count their stock qty, delivered lines their received qty; closed requests and the excepted line don't", async () => {
  const rebar = await H.item("Steel rebar 12mm"); // 5 at JVC
  const mk = async (status: string, stock: number | null, received = 0) => {
    const id = await draft();
    const l = (await q.getLines(id))[0];
    await run("UPDATE mr_request_lines SET item_id=?, status=?, stock_qty=?, received_qty=? WHERE id=?", rebar, status, stock, received, l.id);
    return { id, line: l.id };
  };
  assert.equal(await q.promised(rebar, JVC), 0);
  const a = await mk("in_stock", 2);
  const b = await mk("pending_approval", 1);
  await mk("pending_approval", null); // no stock qty → 0
  await mk("delivered", 9, 0.5);
  await mk("partially_delivered", null, 0.25);
  await mk("to_buy", 4); // not promised
  await mk("issued", 4, 4);
  assert.equal(await q.promised(rebar, JVC), 3.75);
  assert.equal(await q.promised(rebar, JVC, a.line), 1.75);
  assert.equal(await q.promised(rebar, AYL), 0);
  assert.equal(await q.freeStock(rebar, JVC), 5 - 3.75);
  assert.equal(await q.freeStock(rebar, JVC, b.line), 5 - 2.75);
  await run("UPDATE mr_requests SET closed_at='x' WHERE id=?", a.id);
  assert.equal(await q.promised(rebar, JVC), 1.75);
});

// ---------- people ----------
test("usersWithRole: by role, optionally a site (all-site roles always match)", async () => {
  const id = (await run("INSERT INTO users (name, email, password_hash, created_at) VALUES ('SK AYL', 'skayl@x.local', 'x', 'x')")).id;
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, id, "store_keeper", AYL, "x");
  const emails = async (site?: number) => (await q.usersWithRole(H.madar, "store_keeper", site)).map((u) => u.email).sort();
  assert.ok((await emails()).includes("store@demo.local") && (await emails()).includes("skayl@x.local"));
  assert.ok((await emails(AYL)).includes("skayl@x.local"));
  assert.ok(!(await emails(JVC)).includes("skayl@x.local"));
  assert.ok((await emails(JVC)).includes("store@demo.local"));
  await run("UPDATE users SET active=0 WHERE id=?", id);
  assert.ok(!(await emails(AYL)).includes("skayl@x.local"), "inactive users left out");
  assert.deepEqual(await q.usersWithRole(taj, "no_role"), []);
});

test("usersWithRole: someone with the role twice is listed once", async () => {
  const id = (await run("INSERT INTO users (name, email, password_hash, created_at) VALUES ('Twice', 'twice@x.local', 'x', 'x')")).id;
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", taj, id, "accounts", null, "x");
  await run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", taj, id, "accounts", null, "x");
  assert.equal((await q.usersWithRole(taj, "accounts")).filter((u) => u.id === id).length, 1);
});

test("userById: id, name, email only", async () => {
  assert.deepEqual(await q.userById(await H.uid(H.TEST)), { id: await H.uid(H.TEST), name: "Test", email: H.TEST });
  assert.equal(await q.userById(-1), undefined);
});

// ---------- POs ----------
test("poTotals: total, VAT rounded to fils, grand total", () => {
  assert.deepEqual(q.poTotals([{ qty: 3, unit_price: 2550 }, { qty: 10, unit_price: 19.5 }], 5), { total: 7845, vat: 392.25, grand: 8237.25 });
  assert.deepEqual(q.poTotals([], 5), { total: 0, vat: 0, grand: 0 });
  assert.deepEqual(q.poTotals([{ qty: 1, unit_price: 0.33 }], 5), { total: 0.33, vat: 0.02, grand: 0.35 });
  assert.deepEqual(q.poTotals([{ qty: 2, unit_price: 100 }], 0), { total: 200, vat: 0, grand: 200 });
});

test("getPo / getPoLines: company scoped; unknown id undefined/empty", async () => {
  assert.equal(await q.getPo(-1, H.madar), undefined);
  assert.deepEqual(await q.getPoLines(-1), []);
  const sup = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? LIMIT 1", H.madar));
  const po = (await run("INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, created_by, created_at) VALUES (?,?,?,?,?,?,?)",
    H.madar, "LPO-UNIT-1", JVC, sup, "draft", await H.uid(H.TEST), "x")).id;
  await run("INSERT INTO mr_po_lines (po_id, description, unit, qty, unit_price, has_expiry) VALUES (?,?,?,?,?,1)", po, "Direct buy", "pcs", 2, 5);
  const p = (await q.getPo(po, H.madar))!;
  assert.equal(p.supplier_name, "Al Noor Building Materials LLC");
  assert.equal(p.created_by_name, "Test");
  assert.equal(p.decided_by_name, null);
  assert.equal(await q.getPo(po, mankhool), undefined);
  const pl = await q.getPoLines(po);
  assert.equal(pl.length, 1);
  assert.equal(pl[0].request_id, null, "direct purchase line has no request");
  assert.equal(pl[0].has_expiry, 1, "falls back to the PO line's own expiry flag");
});

test("poDocs: a PO's proforma invoices, newest first, with the uploader's name; PO_OUT lists the sent-or-later statuses", async () => {
  const sup = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? LIMIT 1", H.madar));
  const po = (await run("INSERT INTO mr_pos (company_id, number, site_id, supplier_id, status, created_by, created_at) VALUES (?,?,?,?,?,?,?)",
    H.madar, "LPO-UNIT-DOCS", JVC, sup, "sent", await H.uid(H.TEST), "x")).id;
  assert.deepEqual(await q.poDocs(po), []);
  const a = (await run("INSERT INTO mr_po_docs (company_id, po_id, file, original_name, amount, uploaded_by, uploaded_at) VALUES (?,?,?,?,?,?,?)",
    H.madar, po, "a.pdf", "PI-1.pdf", 100, await H.uid("accounts@demo.local"), "2026-01-01 10:00")).id;
  const b = (await run("INSERT INTO mr_po_docs (company_id, po_id, file, uploaded_by, uploaded_at) VALUES (?,?,?,?,?)", H.madar, po, "b.pdf", null, "2026-01-02 10:00")).id;
  const docs = await q.poDocs(po);
  assert.deepEqual(docs.map((d) => d.id), [b, a]);
  assert.equal(docs[0].kind, "proforma", "default kind");
  assert.equal(docs[0].uploaded_by_name, null);
  assert.equal(docs[1].uploaded_by_name, "Accounts (demo)");
  assert.equal(docs[1].original_name, "PI-1.pdf");
  assert.equal(docs[1].amount, 100);
  assert.deepEqual(await q.poDocs(-1), []);
  assert.deepEqual(q.PO_OUT, ["sent", "confirmed", "partially_delivered", "fully_delivered", "closed"]);
  for (const s of ["draft", "pending_approval", "approved", "rejected", "cancelled"]) assert.ok(!q.PO_OUT.includes(s), s);
});

// ---------- misc lists ----------
test("history: entries for one entity in order, with the user's name", async () => {
  const id = await draft();
  const h = await q.history("request", id);
  assert.equal(h.length, 1);
  assert.equal(h[0].action, "Draft created");
  assert.equal(h[0].user_name, "Site Engineer (demo)");
  await mr.submitRequest(await H.eng(), id);
  assert.deepEqual((await q.history("request", id)).map((x) => x.action).slice(0, 2), ["Draft created", "Submitted"]);
  assert.deepEqual(await q.history("request", -1), []);
});

test("companies: active construction companies only, by id", async () => {
  const before = (await q.companies()).map((c) => c.name);
  assert.deepEqual(before.slice(0, 3), ["Madar Alwadi", "AL MANKHOOL", "TAJ ALSULTAN"]);
  const off = (await run("INSERT INTO companies (name, active) VALUES ('Closed Co', 0)")).id;
  const nc = (await run("INSERT INTO companies (name, is_construction) VALUES ('Not Construction', 0)")).id;
  const ids = (await q.companies()).map((c) => c.id);
  assert.ok(!ids.includes(off) && !ids.includes(nc));
});

test("sites: active only by default, all when asked", async () => {
  await run("UPDATE mr_sites SET active=0 WHERE id=?", await H.site("PPL", taj));
  assert.deepEqual((await q.sites(taj)).map((s) => s.code), ["JVC", "AYL", "AWS"]);
  assert.deepEqual((await q.sites(taj, false)).map((s) => s.code), ["JVC", "AYL", "PPL", "AWS"]);
  assert.deepEqual(await q.sites(-1), []);
});

test("mr.ts re-exports requestStatus from queries", async () => {
  assert.equal(mr.requestStatus, q.requestStatus);
  assert.ok((await all("SELECT 1")).length === 1);
});

test("strict pages: store keepers get only the store work, Accounts only Accounts", () => {
  assert.deepEqual(ROLE_PAGES.store_keeper, ["receiving", "issue", "stock"]);
  assert.deepEqual(ROLE_PAGES.accounts, ["accounts"]);
});

test("accountsOnly: Accounts role or page and nothing else; never Owner/Admin", () => {
  assert.equal(q.accountsOnly(who({}, "accounts")), true);
  assert.equal(q.accountsOnly(who({ pages: ["accounts"] })), true);
  assert.equal(q.accountsOnly(who({ pages: ["accounts"] }, "accounts")), true);
  assert.equal(q.accountsOnly(who({ pages: ["accounts", "pos"] }, "accounts")), false, "has another page");
  assert.equal(q.accountsOnly(who({}, "accounts", "coordinator")), false, "has another role");
  assert.equal(q.accountsOnly(who({ isAdmin: true }, "accounts")), false);
  assert.equal(q.accountsOnly(nobody), false);
});

test("storeLimited / stockSites: a store keeper tied to stores sees only those; wider jobs see all", async () => {
  const jvcKeeper = who({ pages: ["receiving", "issue", "stock"] }, ["store_keeper", JVC]);
  assert.equal(q.storeLimited(jvcKeeper), true);
  assert.deepEqual((await q.stockSites(H.madar, jvcKeeper)).map((s) => s.id), [JVC]);
  assert.equal(q.storeLimited(who({}, "store_keeper")), false, "keeper of all stores");
  assert.equal(q.storeLimited(who({ pages: ["receiving", "stock"] })), false, "pages only: every store");
  assert.equal(q.storeLimited(who({}, ["store_keeper", JVC], "coordinator")), false);
  assert.equal(q.storeLimited(who({ pages: ["reports"] }, ["store_keeper", JVC])), false);
  assert.equal(q.storeLimited(admin), false);
  assert.ok((await q.stockSites(H.madar, admin)).length > 1);
});

test("canSeeLpo: the priced LPO is for buyers, approvers and Accounts, not store keepers", () => {
  assert.equal(q.canSeeLpo(admin), true);
  assert.equal(q.canSeeLpo(who({}, "accounts")), true);
  assert.equal(q.canSeeLpo(who({}, "coordinator")), true);
  assert.equal(q.canSeeLpo(who({}, "purchase_approver")), true);
  assert.equal(q.canSeeLpo(who({ pages: ["approvals"] })), true);
  assert.equal(q.canSeeLpo(who({ pages: ["receiving", "issue", "stock"] }, ["store_keeper", JVC])), false);
  assert.equal(q.canSeeLpo(who({ pages: ["receiving", "issue", "stock"] })), false);
});

test("canRaise: Owner/Admin always; anyone else only with the Raise requests tick", () => {
  assert.equal(q.canRaise(admin), true);
  assert.equal(q.canRaise(who({ pages: ["new_request"] })), true);
  assert.equal(q.canRaise(who({ pages: ["stock", "receiving"] })), false);
  assert.equal(q.canRaise(who({ pages: [] })), false);
});

test("Purchase Orders in the menu: items to buy keep their count, LPOs not sent yet are named next to it", async () => {
  const { buildNav } = await import("../../lib/nav");
  await freshDb();
  const H = await helpers();
  const mr = await import("../../lib/mr");
  const { val } = await import("../../lib/db");
  const { who } = await H.coord();
  const card = async () => { const n = (await buildNav({ cid: H.madar, who: { ...who, pages: ["pos"] } } as any)).find((x) => x.href === "/pos")!; return [n.count, n.waiting]; };
  const sup = Number(await val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));
  const draft = async (lines: any[]) => (await mr.createPo(await H.coord(), { site_id: H.jvc, supplier_id: sup }, lines, true)).id!;
  assert.deepEqual(await card(), [0, "to buy"]);
  const a = await draft([{ description: "Gloves", unit: "pair", qty: 1, unit_price: 5 }]);
  assert.deepEqual(await card(), [1, "LPO not sent yet"]);
  await draft([{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }]);
  assert.deepEqual(await card(), [2, "LPOs not sent yet"]);
  const rid = (await mr.saveDraft(await H.eng(), null, H.header(), [{ description: "Bitumen primer", unit: "pail", qty: 4, est_price: 30 }])).id!;
  await mr.submitRequest(await H.eng(), rid);
  const lid = (await q.getLines(rid))[0].id;
  await mr.stockCheck(await H.store(), lid, { result: "buy" });
  await mr.approve(await H.test(), rid, [{ line_id: lid, action: "approve" }]);
  assert.deepEqual(await card(), [1, "to buy · 2 LPOs not sent"]);
  await mr.poTransition(await H.coord(), a, "cancelled");
  assert.deepEqual(await card(), [1, "to buy · 1 LPO not sent"]);
});

test("supplierMail: the newest LPO email failed, unless the supplier has confirmed or delivered since", async () => {
  const poId = 987654;
  const mail = async (status: string, at: string) => await run("INSERT INTO mr_mail_log (company_id, to_addr, intended_to, subject, html, status, created_at, po_id) VALUES (?,?,?,?,?,?,?,?)", H.madar, "s@s.com", "s@s.com", "LPO", "", status, at, poId);
  const po = { id: poId, sent_at: "2026-01-01 08:00:00", confirmed_at: null as string | null };
  assert.deepEqual(await q.supplierMail({ ...po, sent_at: null }), { failed: false, reached: false }, "not sent");
  assert.deepEqual(await q.supplierMail(po), { failed: false, reached: true }, "marked sent by hand");
  await mail("failed", "2026-01-01 08:00:00");
  assert.deepEqual(await q.supplierMail(po), { failed: true, reached: false });
  assert.deepEqual(await q.supplierMail({ ...po, confirmed_at: "2026-01-01 09:00:00" }), { failed: false, reached: true }, "confirmed after it: they have it");
  await mail("sent", "2026-01-01 10:00:00");
  assert.deepEqual(await q.supplierMail(po), { failed: false, reached: true });
  await mail("failed", "2026-01-01 11:00:00");
  assert.deepEqual(await q.supplierMail({ ...po, confirmed_at: "2026-01-01 09:00:00" }), { failed: true, reached: true }, "sending it again failed, but they have the first one");
});
