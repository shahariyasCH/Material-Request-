"use server";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { redirect as nextRedirect, RedirectType } from "next/navigation";
import { login, loginLocked, logout, requireCtx, setCompany, type AppCtx } from "@/lib/auth";
import { BusyError, CLEAR_OUTBOX, UPLOAD_DIR, one, run } from "@/lib/db";
import { UnsureError, once } from "@/lib/once";
import { APP_URL, checkLink, markLinkUsed, resendMail, saveEmailSettings, sendTestMail } from "@/lib/mail";
import { saveWaSettings, sendTestWhatsApp } from "@/lib/whatsapp";
import * as mr from "@/lib/mr";
import { receivingSites } from "@/lib/receiving";
import { AGENT_SETTINGS } from "@/lib/agents";
import { MrError, accountsOnly, canPage, canRaise, canReports, canSettings, getLines, loadWho, type Ctx } from "@/lib/queries";
import { runAutomation } from "@/lib/automation";
import { emailReport } from "@/lib/report";
import { saveChatDraft, type SaveOut } from "@/lib/assistant-save";
import type { Mode } from "@/lib/assistant";

/**
 * Every action ends here. It REPLACES the page in the browser history (a finished step is not a page to go back to)
 * and drops the pages kept for back/forward, so Back can never show a stale page with buttons for a step already done.
 */
function redirect(to: string): never {
  revalidatePath("/", "layout");
  nextRedirect(to, RedirectType.replace);
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const num = (fd: FormData, k: string) => Number(fd.get(k));

function withMsg(target: string, kind: "ok" | "err", msg: string) {
  const u = new URL(target, "http://x");
  u.searchParams.delete("ok");
  u.searchParams.delete("err");
  u.searchParams.set(kind, msg);
  u.searchParams.set("n", Date.now().toString(36)); // the same message twice is still a new answer (forms and the busy button wait for it)
  return u.pathname + u.search + u.hash;
}

/** `refused`: something was saved (a draft), but the rest was refused; the person goes on from `at`. */
type Done = mr.Result & { refused?: string; at?: string };
const isRefusal = (e: unknown): e is Error => e instanceof MrError || e instanceof BusyError;

/** What was typed, to tell a repeat of the same save from a changed one. */
function contentOf(fd: FormData): string {
  const h = crypto.createHash("sha256");
  for (const [k, v] of fd.entries()) if (k !== "once" && !k.startsWith("$")) h.update(JSON.stringify([k, typeof v === "string" ? v : [v.name, v.size]]));
  return h.digest("base64url").slice(0, 16);
}
const CHANGED = "Your first try was already saved, without your last changes. Check it here.";

/**
 * Run a rule; on success go to `ok` (or back) with its notice, on a rule refusal go back with the message.
 * With the form (`fd`), the same save arriving twice is done once (lib/once.ts; the key comes from BusyFeedback).
 */
async function act(back: string, fn: (ctx: AppCtx) => Promise<Done | void> | Done | void, ok?: (r: mr.Result) => string, fd?: FormData): Promise<never> {
  const ctx = await requireCtx();
  let to: string;
  try {
    const content = fd ? contentOf(fd) : "";
    const { r, c } = await once(fd?.get("once"), ctx.who.id, async () => ({ r: ((await fn(ctx)) || {}) as Done, c: content }));
    const target = r.at || (ok ? ok(r) : back);
    to = r.refused ? withMsg(target, "err", r.refused) : c === content ? withMsg(target, "ok", r.notice || "Saved.") : withMsg(target, "err", CHANGED);
  } catch (e) {
    if (isRefusal(e)) to = withMsg(back, "err", e.message);
    else throw e;
  }
  redirect(to);
}

const IMAGE_TYPES: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
/** Papers such as a proforma invoice: a PDF, or a photo of it. */
const DOC_TYPES: Record<string, string> = { ...IMAGE_TYPES, "application/pdf": ".pdf" };
async function saveUpload(file: FormDataEntryValue | null, prefix: string, docs = false): Promise<string | null> {
  if (!file || typeof file === "string" || file.size === 0) return null;
  const ext = (docs ? DOC_TYPES : IMAGE_TYPES)[file.type];
  if (!ext) throw new MrError(docs ? "The file must be a PDF, or a JPEG, PNG or WebP photo." : "Photos and images must be JPEG, PNG or WebP.");
  if (file.size > 8 * 1024 * 1024) throw new MrError(`${docs ? "File" : "Image"} is too large (max 8 MB).`);
  const bytes = Buffer.from(await file.arrayBuffer());
  // A file called .pdf must really be one (the browser's type comes from the file name).
  if (ext === ".pdf" && bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new MrError("That file is not a real PDF.");
  const name = `${prefix}-${crypto.randomBytes(8).toString("hex")}${ext}`;
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, name), bytes);
  return name;
}

const dropUpload = (name: string) => fs.rmSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, name), { force: true });
/** The name the file had on the phone or computer, safe to show and to attach. */
const fileName = (file: FormDataEntryValue | null) => (file && typeof file !== "string" ? file.name.replace(/[^\w.() -]+/g, "_").slice(0, 120) : "");

// ---------- session ----------
export async function loginAction(fd: FormData) {
  const ok = await login(str(fd, "email"), str(fd, "password"));
  if (!ok) redirect(withMsg("/login", "err", loginLocked(str(fd, "email")) ? "Too many wrong passwords. Wait 15 minutes, then try again." : "Wrong email or password."));
  const next = str(fd, "next");
  redirect(next.startsWith("/") && !next.startsWith("//") ? next : "/home");
}
export async function logoutAction() {
  await logout();
  redirect("/login");
}
export async function switchCompanyAction(fd: FormData) {
  await requireCtx();
  await setCompany(num(fd, "company_id"));
  redirect(`/home?n=${Date.now().toString(36)}`);
}

// ---------- requests ----------
export async function saveRequestAction(fd: FormData) {
  const id = num(fd, "id") || null;
  const back = id ? `/requests/${id}/edit` : "/requests/new?manual=1";
  const header: mr.HeaderIn = Object.fromEntries(
    ["site_id", "type", "required_by", "delivery_location", "notes", "requester_role", "vehicle_type", "offloading_method", "offloading_crew", "access_checked", "storage_location"].map((k) => [k, fd.get(k)]),
  ) as mr.HeaderIn;
  let lines: mr.LineIn[] = [];
  try {
    lines = JSON.parse(str(fd, "lines_json") || "[]");
  } catch {
    lines = [];
  }
  const submit = str(fd, "intent") === "submit";
  await act(back, async (ctx) => {
    if (!id && !canRaise(ctx.who)) throw new MrError("You cannot raise requests. Ask the Owner/Admin to tick “Raise requests” for you on the Users page.");
    const r = await mr.saveDraft(ctx, id, header, lines);
    if (!submit) return { id: r.id, notice: "Draft saved." };
    try {
      return await mr.submitRequest(ctx, r.id!);
    } catch (e) {
      // The draft exists now: go on from it, so sending again does not make a second one.
      if (isRefusal(e)) return { id: r.id, refused: `Draft saved, but not submitted: ${e.message}`, at: `/requests/${r.id}/edit` };
      throw e;
    }
  }, (r) => `/requests/${r.id}`, id ? undefined : fd);
}

export async function submitRequestAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/requests/${id}`, async (ctx) => await mr.submitRequest(ctx, id), undefined, fd);
}

function decisionsFrom(fd: FormData, lineIds: number[]): mr.Decision[] {
  return lineIds.map((lid) => ({
    line_id: lid,
    action: (str(fd, `d_${lid}`) || "skip") as mr.Decision["action"],
    qty: fd.get(`q_${lid}`) ?? undefined,
    reason: fd.get(`r_${lid}`) ?? undefined,
  }));
}

export async function approveAction(fd: FormData) {
  const id = num(fd, "request_id");
  const back = str(fd, "back") || `/requests/${id}`;
  await act(back, async (ctx) => {
    const ids = (await getLines(id)).filter((l) => l.status === "pending_approval").map((l) => l.id);
    return await mr.approve(ctx, id, decisionsFrom(fd, ids));
  }, () => (back.startsWith("/approvals") ? back : `/requests/${id}`), fd);
}

export async function amendAction(fd: FormData) {
  const id = num(fd, "request_id");
  await act(`/requests/${id}`, async (ctx) =>
    await mr.amendLine(ctx, num(fd, "line_id"), {
      description: fd.get("description"), unit: fd.get("unit"), qty: fd.get("qty"), // the price is not on the form: it stays as it is
      location_of_use: fd.get("location_of_use"), purpose: fd.get("purpose"),
    }, fd.get("reason")),
  );
}

export async function cancelRequestAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/requests/${id}`, async (ctx) => await mr.cancelRequest(ctx, id, fd.get("reason")));
}

export async function deleteRequestAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/requests/${id}`, async (ctx) => await mr.deleteRequest(ctx, id, fd.get("reason")), () => "/requests");
}

export async function stockCheckAction(fd: FormData) {
  const id = num(fd, "request_id");
  await act(`/requests/${id}#stock-check`, async (ctx) =>
    await mr.stockCheck(ctx, num(fd, "line_id"), { item_id: fd.get("item_id"), new_item_name: fd.get("new_item_name"), new_item_reorder: fd.get("new_item_reorder"), result: fd.get("result") }),
  );
}

/** The GIN form: ticked lines go out together on one Goods Issue Note. */
export async function issueGinAction(fd: FormData) {
  const id = num(fd, "request_id");
  const sig = str(fd, "signature");
  const ids = fd.getAll("line_ids").map(String);
  // The form is on the Issue to Site page: a refusal goes back there, a GIN opens the request (print / sign it).
  await act(`/issue/${id}`, async (ctx) => await mr.issueGin(ctx, {
    request_id: id, location: fd.get("location"), floor: fd.get("floor") ?? (str(fd, "has_floors") ? "" : undefined), cost_code: fd.get("cost_code"), department: fd.get("department"), received_by: fd.get("received_by"),
    signature: /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig) && sig.length < 400_000 ? sig : null,
    source_site_id: fd.get("source_site_id"), transfer_note: fd.get("transfer_note"), notes: fd.get("notes"),
    lines: ids.map((lid) => ({ line_id: lid, shown_qty: fd.get(`qty_${lid}`), expected_return: fd.get(`ret_${lid}`), spec: fd.get(`spec_${lid}`), remarks: fd.get(`rem_${lid}`) })),
  }), () => `/requests/${id}`, fd);
}
/**
 * Tools → Issue a tool (no request). An outside person's Emirates ID photo is saved first; if a rule then
 * refuses, and no one on the list uses it, it is removed again.
 */
export async function directIssueAction(fd: FormData) {
  // From the Goods out button (Stock, Issue to Site), or from Issue a tool.
  const from = str(fd, "from");
  const back = from ? `/stock/do/out?store=${num(fd, "site_id") || ""}${from === "issue" ? "&from=issue" : ""}` : "/tools/new";
  const ctx0 = await requireCtx();
  const outside = str(fd, "to_kind") === "outside";
  let eid: string | null = null;
  try {
    if (outside) eid = await saveUpload(fd.get("eid"), `eid-c${ctx0.cid}`, true);
  } catch (e) {
    if (e instanceof MrError) redirect(withMsg(back, "err", e.message));
    throw e;
  }
  const items = fd.getAll("item_id").map(String), qtys = fd.getAll("qty").map(String), unitsIn = fd.getAll("unit").map(String);
  try {
    await act(back, async (ctx) => await mr.directIssue(ctx, {
      site_id: fd.get("site_id"), to_kind: fd.get("to_kind"), floor: fd.get("floor") ?? (str(fd, "has_floors") ? "" : undefined), location: fd.get("location"), purpose: fd.get("purpose"),
      expected_return: fd.get("expected_return"), notes: fd.get("notes"), borrower_id: fd.get("borrower_id"), name: fd.get("name"),
      emp_no: fd.get("emp_no"), eid_no: fd.get("eid_no"), phone: fd.get("phone"), company_name: fd.get("company_name"), eid_file: eid,
      lines: items.map((item_id, i) => ({ item_id, qty: qtys[i], unit: unitsIn[i] })),
    }), () => (from === "stock" ? "/stock" : from === "issue" ? "/issue" : "/tools"), fd);
  } finally {
    if (eid && !await one("SELECT 1 FROM mr_borrowers WHERE eid_file=?", eid)) fs.rmSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, eid), { force: true });
  }
}
const photoInUse = async (photo: string) => !!await one("SELECT 1 FROM mr_issue_returns WHERE photo=? UNION ALL SELECT 1 FROM mr_line_returns WHERE photo=? UNION ALL SELECT 1 FROM mr_tool_complaints WHERE photo=?", photo, photo, photo);
/** Saves the photo first; if a rule then refuses, it is removed again. */
async function withPhoto(fd: FormData, prefix: string, back: string, fn: (photo: string | null) => Promise<void>) {
  const ctx0 = await requireCtx();
  let photo: string | null = null;
  try {
    photo = await saveUpload(fd.get("photo"), `${prefix}-c${ctx0.cid}`);
  } catch (e) {
    if (e instanceof MrError) redirect(withMsg(back, "err", e.message));
    throw e;
  }
  try {
    await fn(photo);
  } finally {
    if (photo && !await photoInUse(photo)) {
      fs.rmSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, photo), { force: true });
    }
  }
}
/** Tools → History / Complaints: Owner/Admin deletes one finished record, or all finished ones of the stores shown. */
export async function deleteToolHistoryAction(fd: FormData) {
  const what = str(fd, "what") === "complaint" ? "complaint" as const : "issue" as const, store = num(fd, "store");
  await act(`/tools?view=${what === "complaint" ? "complaints" : "all"}${store ? `&store=${store}` : ""}`, async (ctx) => {
    // The company is chosen per browser: switched in another tab, this page still shows the old one's records.
    if (num(fd, "company") !== ctx.cid) throw new MrError("The company was changed. Nothing was deleted: look at the list again.");
    const { photos, ...r } = await mr.deleteToolHistory(ctx, what, str(fd, "all") === "1"
      ? { siteIds: (await receivingSites(ctx.cid, ctx.who)).map((x) => x.id).filter((id) => !store || id === store) }
      : { id: num(fd, "id") });
    // A damaged tool's photo is on the return and on its complaint: the file goes with the last of them.
    for (const f of new Set(photos)) if (!await photoInUse(f)) dropUpload(f);
    return r;
  });
}
/** A tool comes back: given out directly (source "issue") or on a request (source "request"). */
export async function toolReturnAction(fd: FormData) {
  const req = str(fd, "source") === "request";
  const lineId = num(fd, "line_id");
  const back = `/tools/${req ? `r${lineId}` : num(fd, "issue_id")}`;
  // Someone who keeps the store without the Tools page (Receiving only) stays on this tool, which then says Finished.
  const list = canPage((await requireCtx()).who, "issue") ? "/tools" : back;
  await withPhoto(fd, "ret", back, (photo) => act(back, async (ctx) => {
    const input = { qty: fd.get("qty"), condition: fd.get("condition"), note: fd.get("note"), photo };
    return req ? await mr.returnTool(ctx, lineId, input) : await mr.returnDirect(ctx, lineId, input);
  }, (r) => (r.done ? list : back), fd));
}
export async function extendToolAction(fd: FormData) {
  const req = str(fd, "source") === "request";
  const id = num(fd, "id");
  await act(`/tools/${req ? "r" : ""}${id}`, async (ctx) => await mr.extendTool(ctx, req ? "request" : "issue", id, fd.get("date")), undefined, fd);
}
export async function reportComplaintAction(fd: FormData) {
  await withPhoto(fd, "tc", "/tools/complaint", (photo) => act("/tools/complaint", async (ctx) => await mr.reportComplaint(ctx, {
    site_id: fd.get("site_id"), item_id: fd.get("item_id"), qty: fd.get("qty"), problem: fd.get("problem"), photo,
  }), () => "/tools?view=complaints", fd));
}
export async function sendToRepairAction(fd: FormData) {
  await act("/tools?view=complaints", async (ctx) => await mr.sendToRepair(ctx, num(fd, "id"), fd.get("place")), undefined, fd);
}
export async function finishComplaintAction(fd: FormData) {
  await act("/tools?view=complaints", async (ctx) => await mr.finishComplaint(ctx, num(fd, "id"), { result: fd.get("result"), qty: fd.get("qty"), note: fd.get("note") }), undefined, fd);
}

/** Issue to Site → Not issue: the ticked lines stay in the store, with the reason. */
export async function notIssueAction(fd: FormData) {
  const id = num(fd, "request_id");
  await act(`/issue`, async (ctx) => await mr.notIssue(ctx, id, fd.getAll("line_ids").map(String), fd.get("reason")), undefined, fd);
}
export async function signGinAction(fd: FormData) {
  const id = num(fd, "request_id");
  await act(`/requests/${id}`, async (ctx) => await mr.signGin(ctx, num(fd, "gin_id"), str(fd, "step") === "authorise" ? "authorise" : "verify"));
}

export async function issueAction(fd: FormData) {
  const id = num(fd, "request_id");
  await act(`/requests/${id}`, async (ctx) => await mr.issueLine(ctx, num(fd, "line_id"), { location: fd.get("location"), expected_return: fd.get("expected_return") }));
}

export async function closeRequestAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/requests/${id}`, async (ctx) => await mr.closeRequest(ctx, id));
}

// ---------- purchase orders ----------
async function resolveSupplier(ctx: Ctx, fd: FormData): Promise<number | string> {
  const v = str(fd, "supplier");
  if (v === "new") return await mr.createSupplier(ctx, { name: fd.get("new_supplier_name"), phone: fd.get("new_supplier_phone"), email: fd.get("new_supplier_email"), address: fd.get("new_supplier_address"), trn: fd.get("new_supplier_trn") });
  if (v.startsWith("other:")) return await mr.supplierIntoCompany(ctx, Number(v.slice(6)));
  return v;
}

export async function savePoAction(fd: FormData) {
  const id = num(fd, "id") || null;
  const site = str(fd, "site_id");
  const back = id ? `/pos/${id}/edit` : `/pos/new?site=${site}`;
  let lines: mr.PoLineIn[] = [];
  try {
    lines = JSON.parse(str(fd, "lines_json") || "[]");
  } catch {
    lines = [];
  }
  await act(back, async (ctx) => {
    const supplier_id = await resolveSupplier(ctx, fd);
    const header: mr.PoHeaderIn = {
      site_id: site, supplier_id, payment_terms: fd.get("payment_terms"), delivery_date: fd.get("delivery_date"), contact_person: fd.get("contact_person"),
      quotation_ref: fd.get("quotation_ref"), quotation_date: fd.get("quotation_date"), notes: fd.get("notes"), vat_rate: fd.get("vat_rate"), cc_emails: fd.get("cc_emails"),
    };
    const asDraft = fd.get("draft") === "1";
    return id ? await mr.updatePo(ctx, id, header, lines, asDraft) : await mr.createPo(ctx, header, lines, asDraft);
  }, (r) => `/pos/${r.id}`, id ? undefined : fd);
}
export async function submitPoDraftAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/pos/${id}`, async (ctx) => await mr.submitPoDraft(ctx, id), undefined, fd);
}

const supplierFields = (fd: FormData) => ({
  name: fd.get("name"), contact_person: fd.get("contact_person"), phone: fd.get("phone"), email: fd.get("email"), address: fd.get("address"),
  trn: fd.get("trn"), trade_licence: fd.get("trade_licence"), categories: fd.get("categories"), bank_account: fd.get("bank_account"),
});
export async function saveSupplierAction(fd: FormData) {
  const id = num(fd, "id") || null;
  await act(id ? `/suppliers/${id}` : "/suppliers", async (ctx) => await mr.saveSupplier(ctx, id, supplierFields(fd)), (r) => `/suppliers/${r.id}`, id ? undefined : fd);
}
export async function setSupplierActiveAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/suppliers/${id}`, async (ctx) => await mr.setSupplierActive(ctx, id, str(fd, "active") === "1"));
}

export async function decidePoAction(fd: FormData) {
  const id = num(fd, "id");
  await act(str(fd, "back") || `/pos/${id}`, async (ctx) => await mr.decidePo(ctx, id, str(fd, "decision") === "approve", fd.get("reason")), undefined, fd);
}

export async function resendPoEmailAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/pos/${id}`, async (ctx) => await mr.resendPoEmail(ctx, id), undefined, fd);
}

export async function poTransitionAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/pos/${id}`, async (ctx) => await mr.poTransition(ctx, id, str(fd, "to") as any, fd.get("reason")));
}

export async function emailPoToSupplierAction(fd: FormData) {
  const id = num(fd, "id");
  await act(`/pos/${id}`, async (ctx) => await mr.emailPoToSupplier(ctx, id), undefined, fd);
}

/** Payment from the PO page or the Accounts page: back to where it was logged. */
export async function paymentAction(fd: FormData) {
  const id = num(fd, "id");
  const back = str(fd, "back") === "accounts" ? "/accounts" : `/pos/${id}`;
  await act(back, async (ctx) => await mr.logPayment(ctx, id, fd.get("payment_ref")), undefined, fd);
}

/** Proforma invoice upload on the PO. The file is saved first; if a rule then refuses, it is removed again. */
export async function uploadProformaAction(fd: FormData) {
  const id = num(fd, "id");
  const back = `/pos/${id}`; // to the top, where the answer is shown
  const ctx0 = await requireCtx();
  const file = fd.get("file");
  let saved: string | null = null;
  try {
    saved = await saveUpload(file, `${str(fd, "kind") === "tax_invoice" ? "ti" : "pi"}-c${ctx0.cid}`, true);
  } catch (e) {
    if (e instanceof MrError) redirect(withMsg(back, "err", e.message));
    throw e;
  }
  const original = file && typeof file !== "string" ? file.name.replace(/[^\w.() -]+/g, "_").slice(0, 120) : "";
  try {
    await act(back, async (ctx) => await mr.uploadProforma(ctx, id, { file: saved || "", original_name: original, doc_ref: fd.get("doc_ref"), amount: fd.get("amount"), notes: fd.get("notes"), kind: fd.get("kind"), grn_id: fd.get("grn_id") }), undefined, fd);
  } finally {
    // act() always ends in a redirect (thrown); a refused upload leaves no record, so its file goes too.
    if (saved && !await one("SELECT 1 FROM mr_po_docs WHERE file=?", saved)) fs.rmSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, saved), { force: true });
  }
}

/**
 * The supplier's upload page (no sign-in): the private link of the LPO is the permission. The file is saved first;
 * if a rule then refuses, it is removed again.
 */
export async function supplierUploadAction(fd: FormData) {
  const token = str(fd, "token");
  const back = `/supplier/${encodeURIComponent(token)}`;
  const po = await mr.poByToken(token);
  if (!po) redirect(withMsg(back, "err", "This upload link is not valid any more. Please reply to the LPO email instead."));
  const kind = str(fd, "kind");
  const file = fd.get("file");
  let saved: string | null = null;
  try {
    saved = await saveUpload(file, `${kind === "tax_invoice" ? "ti" : "pi"}-c${po.company_id}`, true);
  } catch (e) {
    if (e instanceof MrError) redirect(withMsg(back, "err", e.message));
    throw e;
  }
  const original = file && typeof file !== "string" ? file.name.replace(/[^\w.() -]+/g, "_").slice(0, 120) : "";
  let to: string;
  try {
    const content = contentOf(fd);
    const { r, c } = await once(fd.get("once"), `po${po.id}`, async () => ({
      r: await mr.supplierUpload(token, kind, { file: saved || "", original_name: original, doc_ref: fd.get("doc_ref"), amount: fd.get("amount"), doc_date: fd.get("doc_date"), notes: fd.get("notes") }), c: content,
    }));
    to = c === content ? withMsg(back, "ok", r.notice || "Received.") : withMsg(back, "err", CHANGED);
  } catch (e) {
    if (!isRefusal(e)) throw e;
    to = withMsg(back, "err", e.message);
  } finally {
    if (saved && !await one("SELECT 1 FROM mr_po_docs WHERE file=?", saved)) fs.rmSync(path.join(/*turbopackIgnore: true*/ UPLOAD_DIR, saved), { force: true });
  }
  redirect(to);
}

const has = (f: FormDataEntryValue | null) => !!f && typeof f !== "string" && f.size > 0;
const again = (photo: boolean, tax: boolean) => ` Then add the ${[photo && "delivery note photo", tax && "tax invoice"].filter(Boolean).join(" and the ")} again.`;
export async function receiveAction(fd: FormData) {
  const id = num(fd, "po_id");
  const ctx0 = await requireCtx();
  let photo: string | null = null, taxFile: string | null = null;
  const bill = fd.get("tax_file");
  try {
    photo = await saveUpload(fd.get("photo"), `grn-c${ctx0.cid}`);
    taxFile = await saveUpload(bill, `ti-c${ctx0.cid}`, true);
  } catch (e) {
    if (photo) dropUpload(photo);
    // One of the two files was refused: neither is kept, so say which one, and to add both again.
    if (e instanceof MrError) redirect(withMsg(`/pos/${id}/receive`, "err", `${photo || !has(fd.get("photo")) ? "Tax invoice" : "Delivery note photo"}: ${e.message}${again(has(fd.get("photo")), has(bill))}`));
    throw e;
  }
  const ids = String(fd.get("po_line_ids") || "").split(",").filter(Boolean).map(Number);
  try {
    await act(`/pos/${id}/receive`, async (ctx) => {
    try { return await mr.receive(ctx, id, { location: fd.get("location"), dn_ref: fd.get("dn_ref"), photo, tax: { file: taxFile || "", original_name: fileName(bill), doc_ref: fd.get("tax_ref"), amount: fd.get("tax_amount") } }, ids.map((lid) => ({
      po_line_id: lid, qty: fd.get(`qty_${lid}`), rejected: fd.get(`rej_${lid}`), reject_reason: fd.get(`rr_${lid}`),
      batch_date: fd.get(`batch_${lid}`), expiry_date: fd.get(`exp_${lid}`),
    }))); } catch (e) {
      // The typed boxes come back, files do not: say so, or the next Save goes without them.
      if (isRefusal(e) && (photo || taxFile)) throw new MrError(`${e.message}${again(!!photo, !!taxFile)}`);
      throw e;
    } }, () => `/pos/${id}`, fd);
  } finally {
    // Refused, or the same delivery sent twice: this copy of the photo belongs to no GRN.
    if (photo && !await one("SELECT 1 FROM mr_grns WHERE photo=?", photo)) dropUpload(photo);
    if (taxFile && !await one("SELECT 1 FROM mr_po_docs WHERE file=?", taxFile)) dropUpload(taxFile);
  }
}

// ---------- chat / voice helper ----------
/** Confirm on the chat: saves the request, GRN or stock change. Answers instead of redirecting, so the chat can say what happened. */
export async function chatConfirmAction(mode: Mode, draft: unknown, key?: string): Promise<SaveOut> {
  const ctx = await requireCtx();
  const content = crypto.createHash("sha256").update(JSON.stringify([mode, draft ?? null])).digest("base64url").slice(0, 16);
  try {
    // The same Confirm twice (the answer was lost, so it was pressed again) saves once.
    const { out, c } = await once(key, ctx.who.id, async () => ({ out: await saveChatDraft(ctx, mode, draft), c: content }), (x) => x.out.ok || !!x.out.saved);
    if (!out.ok) return out;
    revalidatePath("/", "layout");
    return c === content ? out : { ...out, message: `${out.message} ${CHANGED}` };
  } catch (e) {
    if (e instanceof UnsureError) return { ok: false, message: e.message, unsure: true };
    if (isRefusal(e)) return { ok: false, message: e.message };
    throw e;
  }
}

// ---------- stock ----------
/** Back to the Stock tab the form was on. */
const stockBack = (fd: FormData) => (str(fd, "tab") === "tools" ? "/stock?tab=tools" : "/stock");
export async function createItemAction(fd: FormData) {
  await act(str(fd, "is_tool") === "1" ? "/stock?tab=tools" : "/stock", async (ctx) => await mr.createItem(ctx, { name: fd.get("name"), unit: fd.get("unit"), category: fd.get("category"), reorder_level: fd.get("reorder_level"), is_tool: fd.get("is_tool"), qty: fd.get("qty"), site_id: fd.get("site_id") }), undefined, fd);
}
export async function updateItemAction(fd: FormData) {
  await act(stockBack(fd), async (ctx) => await mr.updateItem(ctx, num(fd, "id"), { name: fd.get("name"), category: fd.get("category"), reorder_level: fd.get("reorder_level") }));
}
export async function setItemToolAction(fd: FormData) {
  await act(stockBack(fd), async (ctx) => await mr.setItemTool(ctx, num(fd, "id"), str(fd, "is_tool") === "1"));
}
/** Goods in, move to another store, correct a count (components/StockDo.tsx). */
export async function stockJobAction(fd: FormData) {
  const job = str(fd, "job") as mr.StockJob;
  if (!["in", "move", "count"].includes(job)) redirect("/stock");
  const col = (k: string) => fd.getAll(k).map(String);
  const ids = col("item_id"), qtys = col("qty"), names = col("new_name"), unitsIn = col("unit"), units = col("new_unit"), tools = col("new_tool");
  await act(`/stock/do/${job}?store=${num(fd, "site_id") || ""}`, async (ctx) => await mr.stockJob(ctx, job, {
    site_id: fd.get("site_id"), to_site_id: fd.get("to_site_id"), note: fd.get("note"),
    lines: ids.map((item_id, i) => ({ item_id, qty: qtys[i], unit: unitsIn[i], new_name: names[i], new_unit: units[i], new_tool: tools[i] })),
  }), () => "/stock", fd);
}
/** Stock → m³ and wheelbarrows. */
export async function siteUnitAction(fd: FormData) {
  await act("/stock/units", async (ctx) => await mr.setSiteUnit(ctx, num(fd, "id"), { big: fd.get("big"), small: fd.get("small"), per: fd.get("per") }), undefined, fd);
}
/** Stock → Floors: something was put on the wrong floor. */
export async function setFloorAction(fd: FormData) {
  const back = /^\/stock\/floors\/\d+(\?[\w=&-]*)?$/.test(str(fd, "back")) ? str(fd, "back") : "/stock/floors";
  await act(back, async (ctx) => await mr.setFloor(ctx, str(fd, "source") === "gin" ? "gin" : "issue", num(fd, "id"), fd.get("floor")), undefined, fd);
}
export async function stockMoveAction(fd: FormData) {
  await act(stockBack(fd), async (ctx) => await mr.stockMove(ctx, { item_id: fd.get("item_id"), site_id: fd.get("site_id"), kind: fd.get("kind"), qty: fd.get("qty"), reason: fd.get("reason"), unit: fd.get("unit") }), undefined, fd);
}
export async function deleteItemAction(fd: FormData) {
  await act(stockBack(fd), async (ctx) => await mr.deleteItem(ctx, num(fd, "id")));
}

// ---------- settings ----------
export async function addRoleAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.addRole(ctx, fd.get("user_id"), fd.get("role"), fd.get("site_id")));
}
export async function removeRoleAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.removeRole(ctx, num(fd, "id")));
}
export async function saveSettingsAction(fd: FormData) {
  const ctx0 = await requireCtx();
  const values: Record<string, unknown> = {};
  for (const k of ["stale_days", "vat_rate", "tool_approval_threshold", "report_to", "new_request_cc", "accounts_emails", "signer_title", "default_contact"]) if (fd.has(k)) values[k] = fd.get(k);
  for (const k of fd.keys()) if (k.startsWith("auto_") && k !== "auto_enabled") values[k] = fd.get(k);
  if (fd.has("rules_form")) values.allow_self_approve = fd.get("allow_self_approve") === "1" ? "1" : "0";
  if (fd.has("auto_form")) values.auto_enabled = fd.get("auto_enabled") === "1" ? "1" : "0";
  if (fd.has("agents_form")) for (const k of AGENT_SETTINGS) values[k] = fd.get(k) === "1" ? "1" : "0";
  try {
    for (const k of ["lpo_letterhead", "lpo_signature", "lpo_stamp"]) {
      const saved = await saveUpload(fd.get(k), `${k}-c${ctx0.cid}`);
      if (saved) values[k] = saved;
      if (fd.get(`remove_${k}`) === "1") values[k] = "";
    }
  } catch (e) {
    if (e instanceof MrError) redirect(withMsg("/settings", "err", e.message));
    throw e;
  }
  await act("/settings", async (ctx) => await mr.saveSettings(ctx, values));
}
export async function saveSiteAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.saveSite(ctx, num(fd, "id") || null, { code: fd.get("code"), name: fd.get("name"), kind: fd.get("kind"), store_name: fd.get("store_name"), project_ref: fd.get("project_ref"), active: fd.get("active") ?? "0" }));
}
export async function addZoneAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.addZone(ctx, fd.get("site_id"), fd.get("name")));
}
export async function removeZoneAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.removeZone(ctx, num(fd, "id")));
}
export async function addFloorAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.addFloor(ctx, fd.get("site_id"), fd.get("name")));
}
export async function moveFloorAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.moveFloor(ctx, num(fd, "id"), str(fd, "dir") === "up"));
}
export async function removeFloorAction(fd: FormData) {
  await act("/settings", async (ctx) => await mr.removeFloor(ctx, num(fd, "id")));
}
export async function emailReportAction(fd: FormData) {
  const back = str(fd, "back") || "/reports";
  await act(back, async (ctx) => {
    if (!canReports(ctx.who) && !canSettings(ctx.who)) throw new MrError("You cannot send the report.");
    return { notice: `Report: ${await emailReport(ctx.cid, ctx.who)}` };
  });
}

export async function runAutomationAction() {
  await act("/settings", async (ctx) => {
    if (!canSettings(ctx.who)) throw new MrError("Only Settings users can run the reminders.");
    const done = await runAutomation({ anyHour: true });
    return { notice: done.length ? `Reminders run: ${done.join(" · ")}` : "Reminders run: nothing is due right now." };
  });
}

// ---------- users ----------
export async function createUserAction(fd: FormData) {
  await act("/users", async (ctx) => await mr.createUser(ctx, { name: fd.get("name"), email: fd.get("email"), password: fd.get("password"), is_admin: fd.get("is_admin"), job_title: fd.get("job_title"), phone: fd.get("phone"), phone_whatsapp: fd.get("phone_whatsapp"), pages: fd.getAll("pages").map(String) }));
}
export async function setUserPhoneAction(fd: FormData) {
  await act("/users", async (ctx) => await mr.setUserPhone(ctx, num(fd, "id"), fd.get("phone"), fd.get("phone_whatsapp")));
}
export async function setUserTitleAction(fd: FormData) {
  await act("/users", async (ctx) => await mr.setUserTitle(ctx, num(fd, "id"), fd.get("job_title")));
}
export async function setUserPagesAction(fd: FormData) {
  await act("/users", async (ctx) => await mr.setUserPages(ctx, num(fd, "id"), fd.getAll("pages").map(String)));
}
export async function setPasswordAction(fd: FormData) {
  await act(str(fd, "back") || "/users", async (ctx) => await mr.setPassword(ctx, num(fd, "id"), fd.get("password")));
}
export async function deleteUserAction(fd: FormData) {
  await act("/users", async (ctx) => await mr.deleteUser(ctx, num(fd, "id")));
}
export async function setUserAdminAction(fd: FormData) {
  await act("/users", async (ctx) => await mr.setUserAdmin(ctx, num(fd, "id"), str(fd, "admin") === "1"));
}
export async function setUserActiveAction(fd: FormData) {
  await act("/users", async (ctx) => await mr.setUserActive(ctx, num(fd, "id"), str(fd, "active") === "1"));
}

// ---------- one-click email links (act as that approver; every rule still applies) ----------
function linkDone(base: string, t: string, kind: "ok" | "err", msg: string): never {
  redirect(withMsg(`${base}?t=${encodeURIComponent(t)}&done=1`, kind, msg));
}

export async function emailRequestDecisionAction(fd: FormData) {
  const t = str(fd, "t");
  const decision = str(fd, "a") === "reject" ? "reject" : "approve";
  const c = await checkLink(t, "request");
  if (!c.ok) linkDone("/email/request", t, "err", c.reason);
  const row = c.row;
  const req = await one<any>("SELECT company_id FROM mr_requests WHERE id=?", row.entity_id);
  if (!req) linkDone("/email/request", t, "err", "This request no longer exists.");
  const who = await loadWho(row.user_id, req.company_id);
  if (!who) linkDone("/email/request", t, "err", "Your account is not active.");
  let msg = "";
  try {
    const pending = (await getLines(row.entity_id)).filter((l) => l.status === "pending_approval");
    if (!pending.length) throw new MrError("Nothing on this request is waiting for approval any more.");
    if (decision === "reject" && !str(fd, "reason").trim()) throw new MrError("A reason is required to reject.");
    const r = await mr.approve({ cid: req.company_id, who }, row.entity_id, pending.map((l) => ({ line_id: l.id, action: decision, reason: fd.get("reason") })), "email link");
    await markLinkUsed(row.id, decision);
    msg = r.notice || "Done.";
  } catch (e) {
    if (e instanceof MrError) linkDone("/email/request", t, "err", e.message);
    throw e;
  }
  linkDone("/email/request", t, "ok", msg);
}

export async function emailPoDecisionAction(fd: FormData) {
  const t = str(fd, "t");
  const decision = str(fd, "a") === "reject" ? "reject" : "approve";
  const c = await checkLink(t, "po");
  if (!c.ok) linkDone("/email/po", t, "err", c.reason);
  const row = c.row;
  const po = await one<any>("SELECT company_id FROM mr_pos WHERE id=?", row.entity_id);
  if (!po) linkDone("/email/po", t, "err", "This PO no longer exists.");
  const who = await loadWho(row.user_id, po.company_id);
  if (!who) linkDone("/email/po", t, "err", "Your account is not active.");
  let msg = "";
  try {
    const r = await mr.decidePo({ cid: po.company_id, who }, row.entity_id, decision === "approve", fd.get("reason"), "email link");
    await markLinkUsed(row.id, decision);
    msg = r.notice || "Done.";
  } catch (e) {
    if (e instanceof MrError) linkDone("/email/po", t, "err", e.message);
    throw e;
  }
  linkDone("/email/po", t, "ok", msg);
}

// ---------- email check ----------
export async function resendMailAction(fd: FormData) {
  const ctx = await requireCtx();
  const id = num(fd, "id");
  if (!ctx.who.isAdmin && !canSettings(ctx.who)) redirect(withMsg(`/outbox?id=${id}`, "err", "Only someone with Settings access can send emails again."));
  const r = await resendMail(id, ctx.cid);
  redirect(withMsg(`/outbox?id=${id}`, r.ok ? "ok" : "err", r.message));
}

/** Empties the Outbox (emails still on their way stay). */
export async function clearOutboxAction() {
  const ctx = await requireCtx();
  if (!ctx.who.isAdmin && !canSettings(ctx.who)) redirect(withMsg("/outbox", "err", "Only someone with Settings access can clear the Outbox."));
  const gone = (await run(CLEAR_OUTBOX)).changes;
  await mr.log({ cid: ctx.cid, who: ctx.who }, "settings", null, "Outbox", "Outbox cleared", { note: `${gone} email${gone === 1 ? "" : "s"} removed` });
  const why = await one("SELECT 1 FROM mr_mail_log LIMIT 1") ? " The emails left are still on their way, or belong to an LPO email that failed and must be sent again." : "";
  redirect(withMsg("/outbox", "ok", gone ? `Outbox cleared: ${gone} email${gone === 1 ? "" : "s"} removed.${why}` : why ? `Nothing to clear.${why}` : "The Outbox is already empty."));
}

export async function testEmailAction(fd: FormData) {
  const ctx = await requireCtx();
  if (!ctx.who.isAdmin && !canSettings(ctx.who)) redirect("/requests");
  const r = await sendTestMail(ctx.cid, { id: ctx.who.id, name: ctx.who.name, email: ctx.who.email });
  redirect(withMsg(str(fd, "back") || "/outbox", r.ok ? "ok" : "err", r.message));
}

/** Settings → WhatsApp: the on/off switch. Admins only. */
export async function saveWaSettingsAction(fd: FormData) {
  const ctx = await requireCtx();
  const back = "/settings?tab=whatsapp";
  if (!ctx.who.isAdmin) redirect(withMsg(back, "err", "Only an admin can change the WhatsApp settings."));
  const on = str(fd, "enabled") === "1";
  await saveWaSettings(ctx.who.id, { enabled: on });
  redirect(withMsg(back, "ok", on ? "WhatsApp is on." : "WhatsApp is off. Emails still go out."));
}
export async function testWhatsAppAction() {
  const ctx = await requireCtx();
  if (!ctx.who.isAdmin) redirect("/home");
  const me = await one<any>("SELECT id, phone FROM users WHERE id=?", ctx.who.id);
  const r = await sendTestWhatsApp(ctx.cid, { id: ctx.who.id, phone: me?.phone }, APP_URL);
  redirect(withMsg("/settings?tab=whatsapp", r.ok ? "ok" : "err", r.message));
}

/** Settings → Email: the system-wide master switch and sender name. Admins only. */
export async function saveEmailSettingsAction(fd: FormData) {
  const ctx = await requireCtx();
  if (!ctx.who.isAdmin) redirect(withMsg("/settings", "err", "Only an admin can change the email settings."));
  const on = str(fd, "enabled") === "1";
  await saveEmailSettings(ctx.who.id, on, str(fd, "from_name"));
  redirect(withMsg("/settings", "ok", on ? "Email settings saved. Email is on." : "Email settings saved. Email is off: steps still save, nothing is sent."));
}
