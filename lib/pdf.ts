// HTML → PDF with the computer's own Chrome/Edge (headless), for the MRF, LPO and report attachments.
// One browser is shared and closed after a minute without work. If no browser is found, PDFs are skipped
// (the email still goes, without the attachment) — set MR_CHROME_PATH to point at one.
import crypto from "node:crypto";
import fs from "node:fs";

const CANDIDATES = [
  process.env.MR_CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean) as string[];

export function chromePath(): string | undefined {
  return CANDIDATES.find((p) => fs.existsSync(p));
}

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
