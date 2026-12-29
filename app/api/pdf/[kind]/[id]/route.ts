import fs from "node:fs";
import path from "node:path";
import { currentCtx } from "@/lib/auth";
import { UPLOAD_DIR, one } from "@/lib/db";
import { getGin, ginHtml } from "@/lib/gin";
import { getGrn, grnHtml } from "@/lib/grn";
import { reportPdf, stockPdf } from "@/lib/listpdf";
import { lpoDoc, lpoHtml } from "@/lib/lpo";
import type { LpoDoc } from "@/lib/lpo-pdf";
import { UPLOAD_TYPES } from "@/lib/mail";
import { mrfFooter, mrfHtml } from "@/lib/mrf";
import type { PdfOptions } from "@/lib/pdf";
import { canMakePdf, drawnPdf, filePdf, printPage } from "@/lib/pdf";
import { canPage, canSeeLpo, canSeePos, canSeeRequest, canSettings, getPo, getRequest, requestRef } from "@/lib/queries";

const safe = (s: string) => `${s.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "")}.pdf`;

/**
 * PDFs for signed-in users: /api/pdf/request/ID (the MRF), /api/pdf/po/ID (the LPO),
 * /api/pdf/gin/ID, /api/pdf/grn/ID, /api/pdf/report/SECTION and /api/pdf/stock/SECTION (with the page's filters),
 * /api/pdf/mail/ID?n=0 (an Outbox email's attachment, admins and settings people only).
 * Add dl=1 to save the file instead of opening it, or view=1 for the document as a plain page (the pictures the AI agent shows).
 */
export async function GET(req: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const ctx = await currentCtx();
  const asked = new URL(req.url).searchParams;
  if (!ctx) {
    // A person whose sign-in has ended goes to the sign-in page, not to a page with nothing but this text.
    if (asked.get("view") !== "1" && /text\/html/.test(req.headers.get("accept") || "")) return new Response(null, { status: 303, headers: { Location: "/login", "Cache-Control": "no-store" } });
    return new Response("Sign in first.", { status: 401 });
  }
  const { kind, id } = await params;
  const n = Number(id);
  let html = "";
  let name = "";
  let o: PdfOptions = {};
  let lpo: LpoDoc | undefined; // an LPO is drawn by the app itself, also without Chrome
  if (kind === "request") {
    const r = await getRequest(n, ctx.cid);
    if (!r || !canSeeRequest(ctx.who, r)) return new Response("Not found", { status: 404 });
    html = await mrfHtml(r.id, ctx.cid, { reference: true });
    name = safe(requestRef(r));
    o = { landscape: true, footer: mrfFooter(r) };
  } else if (kind === "gin") {
    const g = await getGin(n, ctx.cid);
    const r = g ? await getRequest(g.request_id, ctx.cid) : null;
    if (!g || !r || !canSeeRequest(ctx.who, r)) return new Response("Not found", { status: 404 });
    html = await ginHtml(g.id, ctx.cid);
    name = safe(g.number);
  } else if (kind === "po") {
    const po = await getPo(n, ctx.cid);
    if (!po || !canSeeLpo(ctx.who)) return new Response("Not found", { status: 404 });
    html = await lpoHtml(po.id, ctx.cid);
    lpo = (await lpoDoc(po.id, ctx.cid)) ?? undefined;
    name = safe(po.number);
  } else if (kind === "grn") {
    const g = await getGrn(n, ctx.cid);
    if (!g || !canSeePos(ctx.who)) return new Response("Not found", { status: 404 });
    html = await grnHtml(g.id, ctx.cid);
    name = safe(g.number);
  } else if (kind === "report" || kind === "stock") {
    const params = Object.fromEntries(new URL(req.url).searchParams);
    const list = kind === "report"
      ? (canPage(ctx.who, "reports") || canPage(ctx.who, "ai") ? await reportPdf(ctx.cid, id, params) : null)
      : (canPage(ctx.who, "stock") || canPage(ctx.who, "ai") ? await stockPdf(ctx.cid, id, params, ctx.who) : null);
    if (!list) return new Response("Not found", { status: 404 });
    html = list.html;
    name = safe(list.name);
    o = { landscape: true, footer: list.footer };
  } else if (kind === "mail") {
    if (!ctx.who.isAdmin && !canSettings(ctx.who)) return new Response("Not found", { status: 404 });
    const m = await one<any>("SELECT attachments FROM mr_mail_log WHERE id=?", n);
    const file = m?.attachments ? JSON.parse(m.attachments)[Number(new URL(req.url).searchParams.get("n") || 0)] : null;
    if (!file) return new Response("Not found", { status: 404 });
    if (file.upload) {
      // An uploaded invoice went with the email: the file itself, under the same rules as when it is sent (lib/mail.ts).
      const p = /^[\w.-]+$/.test(file.upload) ? path.join(UPLOAD_DIR, file.upload) : "";
      if (!p || !fs.existsSync(p)) return new Response("Not found", { status: 404 });
      const as = String(file.filename).replace(/[^\w.-]+/g, "-").replace(/^[-.]+/, "") || path.basename(p);
      return new Response(new Uint8Array(fs.readFileSync(p)), { headers: {
        "Content-Type": UPLOAD_TYPES[path.extname(p).toLowerCase()] || "application/octet-stream", "Content-Disposition": `attachment; filename="${as}"`,
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    html = file.html;
    lpo = file.lpo;
    name = safe(String(file.filename).replace(/\.pdf$/i, ""));
    o = { landscape: file.landscape, footer: file.footer };
  } else return new Response("Not found", { status: 404 });
  if (new URL(req.url).searchParams.get("view") === "1" && html) {
    const width = o.landscape ? 1140 : 860;
    const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${width}"><title>${name}</title><style>html{background:#fff}body{margin:0;padding:28px 32px;box-sizing:border-box}</style></head><body>${html}</body></html>`;
    return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, max-age=30", "X-Content-Type-Options": "nosniff" } });
  }
  // Without Chrome (shared hosting) the app draws the PDF itself. Only opened, not saved: the phone page, with a button that saves the PDF.
  const url = new URL(req.url);
  const save = url.searchParams.get("dl") === "1";
  let pdf = !canMakePdf() && !save ? null : await filePdf({ filename: name, html, ...o, lpo });
  // An LPO without its own drawing (an email from before it) keeps the print page: its paper is made for a browser.
  if (!pdf && save && html && !/LOCAL PURCHASE ORDER/.test(html)) pdf = await drawnPdf(html, name, o);
  if (!pdf) {
    const dl = new URLSearchParams(url.searchParams);
    dl.set("dl", "1");
    const page = printPage(html || "<p>This document cannot be shown here. Please go back to the app and open it from there.</p>", name, o, html && !save ? `${url.pathname}?${dl}` : undefined);
    return new Response(page, { status: html ? 200 : 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  }
  return new Response(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `${save ? "attachment" : "inline"}; filename="${name}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
