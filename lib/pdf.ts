// HTML → PDF with the computer's own Chrome/Edge (headless), for the MRF, LPO and report attachments.
// One browser is shared and closed after a minute without work. If no browser is found, PDFs are skipped
// (the email still goes, with the document in its text) — set MR_CHROME_PATH to point at one, or to "off" for none.
import crypto from "node:crypto";
import fs from "node:fs";
import { EMAIL_CSS } from "./emailcss";
import type { LpoDoc } from "./lpo-pdf";

const CANDIDATES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export function chromePath(): string | undefined {
  const own = process.env.MR_CHROME_PATH;
  if (own === "off") return undefined;
  return [own, ...CANDIDATES].find((p) => p && fs.existsSync(p));
}
/** Can this server make PDFs? Shared hosting has no Chrome: then no email may say that a PDF is attached. */
export const canMakePdf = () => !!chromePath();

const g = globalThis as unknown as { __mrPdf?: { browser: Promise<any> | null; timer: NodeJS.Timeout | null; cache: Map<string, { at: number; pdf: Promise<Buffer | null> }> } };
const state = (g.__mrPdf ??= { browser: null, timer: null, cache: new Map() });

async function browser() {
  if (!state.browser) {
    const exe = chromePath();
    if (!exe) return null;
    const { chromium } = await import("playwright-core");
    state.browser = chromium.launch({ executablePath: exe, headless: true }).catch((e: unknown) => {
      state.browser = null;
      throw e;
    });
  }
  const b = await state.browser;
  if (!b.isConnected()) {
    state.browser = null;
    return browser();
  }
  return b;
}

function closeLater() {
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(async () => {
    const b = state.browser;
    state.browser = null;
    try { (await b)?.close(); } catch {}
  }, 60_000);
  state.timer.unref?.();
}

/** Wrap a document fragment in a page sized for A4 print. */
function page(html: string, title: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title.replace(/[<&]/g, "")}</title>
  <style>body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact;font-family:Arial,Helvetica,sans-serif}</style>
  </head><body>${html}</body></html>`;
}

/**
 * The document as a page of its own, for a server that cannot make PDFs: readable on a phone, with a way back to the app
 * and a button that prints it or saves it as a PDF (`download`: the address of the ready-made PDF, for an LPO). The bar at the top is not printed.
 */
export function printPage(html: string, title: string, o: PdfOptions = {}, download?: string): string {
  const t = title.replace(/\.pdf$/i, "");
  // The MRF and LPO rearrange themselves for a phone; the other forms and lists keep their width and slide sideways.
  const wide = !html.includes("mr-rt");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escFooter(t)}</title>
<style>${EMAIL_CSS}
*{box-sizing:border-box}
html{background:#eef1f5;-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bar{position:sticky;top:0;z-index:10;display:flex;gap:10px;justify-content:center;padding:calc(10px + env(safe-area-inset-top)) 12px 10px;background:#0f172a}
.bar a,.bar button{flex:1;max-width:280px;min-height:52px;display:flex;align-items:center;justify-content:center;border:0;border-radius:12px;padding:8px 12px;font:bold 16px Arial,Helvetica,sans-serif;text-align:center;text-decoration:none;cursor:pointer}
.bar a{background:#fff;color:#0f172a}
.bar button,.bar a.dl{background:#2563eb;color:#fff}
.doc{max-width:${o.landscape ? 1140 : 860}px;margin:12px auto;padding:20px;background:#fff;overflow-x:auto}
.foot{margin-top:18px;padding-top:6px;border-top:1px solid #e3e1ee;font-size:11px;color:#6b6880}
@media only screen and (max-width:760px){.doc{margin:0;padding:14px 12px}.wide>div:first-child{min-width:680px}}
@media print{.bar{display:none!important}html{background:#fff}.doc{max-width:none;margin:0;padding:0;overflow:visible}}
@page{size:A4 ${o.landscape ? "landscape" : "portrait"};margin:12mm}
</style></head><body>
<div class="bar"><a href="/home" id="back">Back to the app</a>${download ? `<a class="dl" href="${escFooter(download)}" download>Download PDF</a>` : '<button type="button" onclick="print()">Print / Save as PDF</button>'}</div>
<div class="doc${wide ? " wide" : ""}">${html}${o.footer ? `<div class="foot">${escFooter(o.footer)}</div>` : ""}</div>
<script>document.getElementById("back").addEventListener("click",function(e){
// Back to the page it was opened from. Opened in a tab of its own: close that tab, and if the phone does not allow it the link goes Home.
if(history.length>1){e.preventDefault();history.back()}else window.close()});</script>
</body></html>`;
}

/** Page options: landscape A4, and a footer line repeated on every page with "Page X of N". */
export type PdfOptions = { landscape?: boolean; footer?: string };

const escFooter = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function render(html: string, title: string, o: PdfOptions): Promise<Buffer | null> {
  const b = await browser();
  if (!b) return null;
  const p = await b.newPage({ viewport: o.landscape ? { width: 1200, height: 850 } : { width: 900, height: 1200 } });
  try {
    await p.setContent(page(html, title), { waitUntil: "load" });
    return await p.pdf({
      format: "A4",
      landscape: !!o.landscape,
      printBackground: true,
      margin: { top: "14mm", right: "12mm", bottom: o.footer ? "18mm" : "12mm", left: "12mm" },
      displayHeaderFooter: !!o.footer,
      headerTemplate: "<span></span>",
      footerTemplate: o.footer
        ? `<div style="width:100%;margin:0 12mm;padding-top:5px;border-top:1px solid #e3e1ee;font:9px Arial,Helvetica,sans-serif;color:#6b6880;display:flex;justify-content:space-between">
            <span>${escFooter(o.footer)}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`
        : "<span></span>",
    });
  } finally {
    await p.close().catch(() => {});
    closeLater();
  }
}

/** The PDF of an email's document. An LPO is drawn by the app itself, so it works without Chrome (shared hosting). */
export async function filePdf(file: { filename: string; html: string; landscape?: boolean; footer?: string; lpo?: LpoDoc }): Promise<Buffer | null> {
  if (file.lpo) {
    try {
      return await (await import("./lpo-pdf")).lpoPdfBuffer(file.lpo);
    } catch (e: any) {
      console.error(`[pdf] could not draw "${file.filename}": ${e?.message || e}`);
    }
  }
  return htmlToPdf(file.html, file.filename, { landscape: file.landscape, footer: file.footer });
}

/** One of the app's own documents drawn as a PDF without Chrome (shared hosting). Null when it could not be drawn. */
export async function drawnPdf(html: string, title: string, o: PdfOptions = {}): Promise<Buffer | null> {
  try {
    return await (await import("./doc-pdf")).docPdfBuffer(html, { title, ...o });
  } catch (e: any) {
    console.error(`[pdf] could not draw "${title}": ${e?.message || e}`);
    return null;
  }
}

/** PDF of an HTML document. The same document asked for again within 2 minutes is made only once. */
export function htmlToPdf(html: string, title = "Document", o: PdfOptions = {}): Promise<Buffer | null> {
  const key = crypto.createHash("sha1").update(html).update(JSON.stringify(o)).digest("hex");
  const now = Date.now();
  for (const [k, v] of state.cache) if (now - v.at > 120_000) state.cache.delete(k);
  const hit = state.cache.get(key);
  if (hit) return hit.pdf;
  const pdf = render(html, title, o).catch((e) => {
    console.error(`[pdf] could not make "${title}": ${e?.message || e}`);
    state.cache.delete(key);
    return null;
  });
  state.cache.set(key, { at: now, pdf });
  return pdf;
}
