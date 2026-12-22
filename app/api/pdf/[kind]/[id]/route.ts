import { currentCtx } from "@/lib/auth";
import { one } from "@/lib/db";
import { getGin, ginHtml } from "@/lib/gin";
import { getGrn, grnHtml } from "@/lib/grn";
import { reportPdf, stockPdf } from "@/lib/listpdf";
import { lpoHtml } from "@/lib/lpo";
import { mrfFooter, mrfHtml } from "@/lib/mrf";
import type { PdfOptions } from "@/lib/pdf";
import { htmlToPdf } from "@/lib/pdf";
import { canPage, canSeePos, canSeeRequest, canSettings, getPo, getRequest, requestRef } from "@/lib/queries";

const safe = (s: string) => `${s.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "")}.pdf`;

/**
 * PDFs for signed-in users: /api/pdf/request/ID (the MRF), /api/pdf/po/ID (the LPO),
 * /api/pdf/gin/ID, /api/pdf/grn/ID, /api/pdf/report/SECTION and /api/pdf/stock/SECTION (with the page's filters),
 * /api/pdf/mail/ID?n=0 (an Outbox email's attachment, admins and settings people only).
 * Add dl=1 to save the file instead of opening it.
 */
export async function GET(req: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const ctx = await currentCtx();
  if (!ctx) return new Response("Sign in first.", { status: 401 });
  const { kind, id } = await params;
  const n = Number(id);
  let html = "";
  let name = "";
  let o: PdfOptions = {};
  if (kind === "request") {
    const r = getRequest(n, ctx.cid);
    if (!r || !canSeeRequest(ctx.who, r)) return new Response("Not found", { status: 404 });
    html = mrfHtml(r.id, ctx.cid, { reference: true });
    name = safe(requestRef(r));
    o = { landscape: true, footer: mrfFooter(r) };
  } else if (kind === "gin") {
    const g = getGin(n, ctx.cid);
    const r = g ? getRequest(g.request_id, ctx.cid) : null;
    if (!g || !r || !canSeeRequest(ctx.who, r)) return new Response("Not found", { status: 404 });
    html = ginHtml(g.id, ctx.cid);
    name = safe(g.number);
  } else if (kind === "po") {
    const po = getPo(n, ctx.cid);
    if (!po || !canSeePos(ctx.who)) return new Response("Not found", { status: 404 });
    html = lpoHtml(po.id, ctx.cid);
    name = safe(po.number);
  } else if (kind === "grn") {
    const g = getGrn(n, ctx.cid);
    if (!g || !canSeePos(ctx.who)) return new Response("Not found", { status: 404 });
    html = grnHtml(g.id, ctx.cid);
    name = safe(g.number);
  } else if (kind === "report" || kind === "stock") {
    const [page, make] = kind === "report" ? ["reports", reportPdf] as const : ["stock", stockPdf] as const;
    const list = canPage(ctx.who, page) ? make(ctx.cid, id, Object.fromEntries(new URL(req.url).searchParams)) : null;
    if (!list) return new Response("Not found", { status: 404 });
    html = list.html;
    name = safe(list.name);
    o = { landscape: true, footer: list.footer };
  } else if (kind === "mail") {
    if (!ctx.who.isAdmin && !canSettings(ctx.who)) return new Response("Not found", { status: 404 });
    const m = one<any>("SELECT attachments FROM mr_mail_log WHERE id=?", n);
    const file = m?.attachments ? JSON.parse(m.attachments)[Number(new URL(req.url).searchParams.get("n") || 0)] : null;
    if (!file) return new Response("Not found", { status: 404 });
    html = file.html;
    name = safe(String(file.filename).replace(/\.pdf$/i, ""));
    o = { landscape: file.landscape, footer: file.footer };
  } else return new Response("Not found", { status: 404 });
  const pdf = await htmlToPdf(html, name, o);
  if (!pdf) {
    // No Chrome on the server (e.g. shared hosting): open the same document as a page that prints itself, so "Save as PDF" still works.
    if (!html) return new Response("PDF could not be made: no Chrome or Edge was found on the server (set MR_CHROME_PATH).", { status: 503 });
    const page = `${html}<script>addEventListener("load",()=>setTimeout(()=>print(),300))</script>`;
    return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  }
  return new Response(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `${new URL(req.url).searchParams.get("dl") === "1" ? "attachment" : "inline"}; filename="${name}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
