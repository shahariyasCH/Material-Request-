// The app's own documents (MRF, GIN, GRN, stock lists, reports) as a real PDF without Chrome, so one tap downloads it on
// shared hosting too. It draws the same HTML that is printed and emailed (lib/mrf.ts, gin.ts, grn.ts, listpdf.ts): only the
// tags and inline styles those use, not any web page. The LPO has its own drawing (lib/lpo-pdf.ts).
import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { FONT_DIR, PLAIN, RTL, orderWords } from "./lpo-pdf";

type Css = Record<string, string>;
type El = { tag: string; css: Css; attrs: Record<string, string>; kids: (El | string)[] };
type Style = { size: number; lead: number; bold: boolean; italic: boolean; under: boolean; nowrap: boolean; color: string; align: string };

// ---------- reading the HTML ----------
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", mdash: "—", ndash: "–", middot: "·" };
const decode = (s: string) => s.replace(/&(#x?[\da-f]+|\w+);/gi, (all, c: string) => {
  if (c[0] !== "#") return NAMED[c.toLowerCase()] ?? all;
  const n = /^#x/i.test(c) ? parseInt(c.slice(2), 16) : Number(c.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
const cssOf = (s = ""): Css => Object.fromEntries(decode(s).split(";").map((d) => [d.slice(0, d.indexOf(":")).trim().toLowerCase(), d.slice(d.indexOf(":") + 1).trim()]).filter(([k]) => k));

export function parseDoc(html: string): El {
  const root: El = { tag: "div", css: {}, attrs: {}, kids: [] };
  const open = [root];
  html = html.replace(/^[\s\S]*?<body\b[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, ""); // the weekly report is a whole page
  for (const m of html.replace(/<(style|script|title)\b[\s\S]*?<\/\1>/gi, "").matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][a-z\d]*)((?:\s+[\w:-]+(?:\s*=\s*"[^"]*")?)*)\s*\/?>|[^<]+|</gi)) {
    const top = open[open.length - 1];
    if (!m[2]) { if (!m[0].startsWith("<!--")) top.kids.push(decode(m[0])); continue; }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = open.findLastIndex((e) => e.tag === tag);
      if (at > 0) open.length = at;
      continue;
    }
    const attrs = Object.fromEntries([...(m[3] || "").matchAll(/([\w:-]+)(?:\s*=\s*"([^"]*)")?/g)].map((a) => [a[1].toLowerCase(), a[2] ?? ""]));
    const el: El = { tag, attrs, css: cssOf(attrs.style), kids: [] };
    top.kids.push(el);
    if (tag !== "br" && tag !== "img") open.push(el);
  }
  return root;
}

// ---------- sizes: 1 px on screen = 0.75 pt on paper, as a browser prints it ----------
const px = (v?: string) => (parseFloat(v || "") || 0) * 0.75;
const num = (v?: string) => (v && /^-?[\d.]+(px)?$/.test(v) ? px(v) : 0);
/** top, right, bottom, left */
function sides(css: Css, name: "padding" | "margin"): number[] {
  const p = (css[name] || "0").split(/\s+/).map(num);
  const all = [p[0], p[1] ?? p[0], p[2] ?? p[0], p[3] ?? p[1] ?? p[0]];
  return ["top", "right", "bottom", "left"].map((s, i) => (css[`${name}-${s}`] ? num(css[`${name}-${s}`]) : all[i]));
}
function line(css: Css, side: string): { w: number; color: string } | null {
  const v = css[`border-${side}`] ?? css.border;
  const m = v && /^([\d.]+)px\s+solid\s+(#\w+)/.exec(v);
  return m ? { w: Number(m[1]) * 0.75, color: m[2] } : null;
}
/** The background, if it shows: the paper is white already. */
function fill(css: Css): string | null {
  const c = /#[\da-f]{3,6}\b/i.exec(css.background || css["background-color"] || "")?.[0] ?? null;
  return c && /^#(fff|ffffff)$/i.test(c) ? null : c;
}

const BLOCK = new Set(["div", "p", "h1", "h2", "h3", "section", "table", "ul", "ol", "li"]);
const isBlock = (k: El | string): k is El => typeof k !== "string" && (k.css.display === "block" || (BLOCK.has(k.tag) && !/^inline/.test(k.css.display || "")));
const hidden = (e: El) => e.css.display === "none";

function styleOf(e: El, up: Style): Style {
  const c = e.css, s = { ...up };
  if (["b", "strong", "th", "h1", "h2", "h3"].includes(e.tag)) s.bold = true;
  if (e.tag === "th") s.align = "center";
  if (["i", "em"].includes(e.tag)) s.italic = true;
  if (e.tag === "u") s.under = true;
  const f = c.font && /^(.*?)([\d.]+)px(?:\/([\d.]+)px)?/.exec(c.font);
  if (f) { s.size = px(f[2]); s.bold = /bold/.test(f[1]); s.italic = /italic/.test(f[1]); s.lead = f[3] ? Number(f[3]) / Number(f[2]) : 1.25; }
  if (c["font-size"]) s.size = px(c["font-size"]);
  if (c["font-weight"]) s.bold = /bold|[6-9]00/.test(c["font-weight"]);
  if (c["font-style"]) s.italic = c["font-style"] === "italic";
  if (/^[\d.]+$/.test(c["line-height"] || "")) s.lead = Number(c["line-height"]);
  if (/^#[\da-f]{3,6}$/i.test(c.color || "")) s.color = c.color;
  if (c["text-align"]) s.align = c["text-align"];
  if (c["white-space"]) s.nowrap = c["white-space"] === "nowrap";
  return s;
}

// ---------- drawing ----------
/** A piece of a line: a word (or part of one), a picture or a tick box. */
type Piece = { t: string; st: Style; w: number; h: number; draw?: (x: number, base: number) => void };
/** What stays together on a line, and whether a space comes before it. */
type Unit = { p: Piece[]; gap: number };
/** One slice of the page, top to bottom. glue: stays with the next one. blank: dropped at the top of a page. */
type Slice = { h: number; draw: (x: number, y: number) => void; glue?: boolean; blank?: boolean; head?: Slice[]; split?: (room: number) => [Slice, Slice] | null };

export type DrawOptions = { title: string; landscape?: boolean; footer?: string };

export async function docPdfBuffer(html: string, o: DrawOptions): Promise<Buffer> {
  const [PW, PH] = o.landscape ? [841.89, 595.28] : [595.28, 841.89];
  const M = 34, TOP = 38, BOTTOM = PH - 46, W = PW - 2 * M;
  const doc = new PDFDocument({ size: "A4", layout: o.landscape ? "landscape" : "portrait", margin: 0, bufferPages: true, info: { Title: o.title.replace(/\.pdf$/i, "") } });
  const out: Buffer[] = [];
  const done = new Promise<Buffer>((ok, bad) => {
    doc.on("data", (b: Buffer) => out.push(b));
    doc.on("end", () => ok(Buffer.concat(out)));
    doc.on("error", bad);
  });
  // A long list must not hold up the other people on the site: let them in every now and then.
  let turn = 0;
  const breathe = async () => { if (++turn % 60 === 0) await new Promise((r) => setImmediate(r)); };

  const own = fs.existsSync(path.join(FONT_DIR, "DejaVuSans.ttf")) && fs.existsSync(path.join(FONT_DIR, "DejaVuSans-Bold.ttf"));
  const font = (t: string, st: Style) => {
    if (PLAIN.test(t) || !own) doc.font(st.bold ? (st.italic ? "Helvetica-BoldOblique" : "Helvetica-Bold") : st.italic ? "Helvetica-Oblique" : "Helvetica").fontSize(st.size);
    else doc.font(path.join(FONT_DIR, st.bold ? "DejaVuSans-Bold.ttf" : "DejaVuSans.ttf")).fontSize(st.size * 0.92);
  };
  const clean = (t: string) => {
    const s = t.replace(/[\x00-\x08\x0b\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\ufeff]/g, "");
    return own || PLAIN.test(s) ? s : [...s].map((c) => (PLAIN.test(c) ? c : "?")).join("");
  };
  const widths = new Map<string, number>();
  const width = (t: string, st: Style) => {
    const key = `${st.size}${st.bold ? "b" : ""}${st.italic ? "i" : ""}|${t}`;
    let w = widths.get(key);
    if (w === undefined) { font(t, st); widths.set(key, (w = doc.widthOfString(t))); }
    return w;
  };
  const word = (t: string, st: Style): Piece => ({ t, st, w: width(t, st), h: st.size * st.lead });
  const rule = (b: { w: number; color: string } | null, x1: number, y1: number, x2: number, y2: number) => { if (b) doc.lineWidth(b.w).strokeColor(b.color).moveTo(x1, y1).lineTo(x2, y2).stroke(); };

  /** A picture (a signature) or a small box with a tick: placed in the line like a word. */
  function atom(e: El, st: Style): Piece | null {
    if (e.tag === "img") {
      const m = /^data:image\/(?:png|jpeg);base64,([\w+/=\s]+)$/.exec(e.attrs.src || "");
      if (!m) return null;
      try {
        const img = (doc as any).openImage(Buffer.from(m[1], "base64"));
        const k = Math.min((num(e.css.height) || 40) / img.height, (num(e.css["max-width"]) || 200) / img.width);
        const w = img.width * k, h = img.height * k;
        return { t: "", st, w, h: h + 2, draw: (x, base) => { doc.image(img, x, base - h, { width: w, height: h }); } };
      } catch { return null; }
    }
    const w = num(e.css.width), h = num(e.css.height), after = sides(e.css, "margin")[1], edge = line(e.css, "left");
    const mine = styleOf(e, st), on = e.kids.filter((k): k is string => typeof k === "string").join("").trim();
    return { t: "", st, w: w + after, h, draw: (x, base) => {
      if (edge) doc.lineWidth(edge.w).strokeColor(edge.color).rect(x, base - h + 1, w, h).stroke();
      // Drawn as two strokes, so it needs no font with a tick in it.
      if (on === "✓") doc.lineWidth(1.3).strokeColor("#111").moveTo(x + w * 0.2, base - h * 0.42 + 1).lineTo(x + w * 0.42, base - h * 0.18 + 1).lineTo(x + w * 0.82, base - h * 0.78 + 1).stroke();
      else if (on) { font(on, mine); doc.fillColor(mine.color).text(on, x + (w - width(on, mine)) / 2, base, { lineBreak: false, baseline: "alphabetic" }); }
    } };
  }

  /** The words of inline content; a null is a line break. */
  function units(kids: (El | string)[], st: Style, into: (Unit | null)[] = [], mem = { gap: false }): (Unit | null)[] {
    const add = (p: Piece) => {
      const last = into[into.length - 1];
      if (last && !mem.gap) last.p.push(p); else into.push({ p: [p], gap: mem.gap && last ? width(" ", p.st) : 0 });
      mem.gap = false;
    };
    for (const k of kids) {
      if (typeof k === "string") {
        clean(k).split(/([ \t\r\n\f]+)/).forEach((t, i) => { if (i % 2) mem.gap = true; else if (t) add(word(t, st)); });
      } else if (hidden(k)) continue;
      else if (k.tag === "br") { into.push(null); mem.gap = false; }
      else if (k.tag === "img" || /inline-block/.test(k.css.display || "")) { const a = atom(k, st); if (a) add(a); }
      else units(k.kids, styleOf(k, st), into, mem);
    }
    return into;
  }
  const unitW = (u: Unit) => u.p.reduce((t, p) => t + p.w, 0);

  /** Inline content as lines that fit; a word longer than the line is cut. */
  function lines(all: (Unit | null)[], w: number, st: Style): Slice[] {
    const rows: Unit[][] = [];
    let cur: Unit[] = [], used = 0;
    const end = () => { rows.push(cur); cur = []; used = 0; };
    const place = (u: Unit) => {
      const uw = unitW(u);
      if (cur.length && used + u.gap + uw > w + 0.01) end();
      if (uw <= w + 0.01 || (u.p.length === 1 && [...u.p[0].t].length < 2)) { used += (cur.length ? u.gap : 0) + uw; cur.push(cur.length ? u : { ...u, gap: 0 }); return; }
      if (u.p.length > 1) { u.p.forEach((p, i) => place({ p: [p], gap: i ? 0 : u.gap })); return; }
      const chars = [...u.p[0].t], s = u.p[0].st;
      let n = Math.min(chars.length - 1, Math.max(1, Math.ceil((chars.length * w) / uw) + 1));
      while (n > 1 && width(chars.slice(0, n).join(""), s) > w) n--;
      place({ p: [word(chars.slice(0, n).join(""), s)], gap: 0 }); end();
      place({ p: [word(chars.slice(n).join(""), s)], gap: 0 });
    };
    for (const u of all) { if (u) place(u); else end(); }
    if (cur.length) end();
    return rows.map((r) => {
      const h = Math.max(st.size * st.lead, ...r.flatMap((u) => u.p.map((p) => p.h)));
      const size = Math.max(0, ...r.flatMap((u) => u.p.map((p) => (p.draw ? 0 : p.st.size)))) || st.size;
      const text = (u: Unit) => u.p.map((p) => p.t).join("");
      const rtl = r.some((u) => RTL.test(text(u)));
      const seq = rtl ? orderWords(r, text) : r;
      const gap = Math.max(0, ...r.map((u) => u.gap));
      const total = seq.reduce((t, u, i) => t + unitW(u) + (i ? (rtl ? gap : u.gap) : 0), 0);
      const tall = r.some((u) => u.p.some((p) => p.draw && p.h > size * 1.6));
      return { h, draw: (x: number, y: number) => {
        const base = tall ? y + h - 2 : y + h / 2 + size * 0.35;
        let at = x + (st.align === "center" ? (w - total) / 2 : st.align === "right" ? w - total : 0);
        seq.forEach((u, i) => {
          if (i) {
            const g = rtl ? gap : u.gap;
            // The line under a text goes on under its spaces.
            if (g && u.p[0].st.under && seq[i - 1].p.at(-1)!.st.under) rule({ w: 0.6, color: "#333" }, at, base + 1.6, at + g, base + 1.6);
            at += g;
          }
          for (const p of u.p) {
            if (p.draw) p.draw(at, base);
            else {
              font(p.t, p.st);
              if (p.t.trim()) doc.fillColor(p.st.color).text(p.t, at, base, { lineBreak: false, baseline: "alphabetic" });
              if (p.st.under) rule({ w: 0.6, color: "#333" }, at, base + 1.6, at + p.w, base + 1.6);
            }
            at += p.w;
          }
        });
      } };
    });
  }

  const blank = (h: number, glue = false): Slice => ({ h, draw: () => {}, blank: true, glue });
  const stack = (s: Slice[], x: number, y: number) => { for (const i of s) { i.draw(x, y); y += i.h; } };
  const high = (s: Slice[]) => s.reduce((t, i) => t + i.h, 0);
  const shift = (s: Slice, dx: number): Slice => ({ ...s, draw: (x, y) => s.draw(x + dx, y), head: s.head?.map((h) => shift(h, dx)), split: s.split && ((r) => { const p = s.split!(r); return p && [shift(p[0], dx), shift(p[1], dx)]; }) });

  /** The content of a block or a cell, from top to bottom. */
  async function flow(kids: (El | string)[], w: number, st: Style): Promise<Slice[]> {
    const all: Slice[] = [];
    let run: (El | string)[] = [];
    const flush = () => { const u = units(run, st); run = []; if (u.length) all.push(...lines(u, w, st)); };
    const blocks = kids.filter((k) => typeof k === "string" || !hidden(k));
    for (let i = 0; i < blocks.length; i++) {
      const k = blocks[i];
      if (!isBlock(k)) { run.push(k); continue; }
      flush();
      const s = await block(k, w, st);
      // A heading stays with the table under it.
      const next = blocks.slice(i + 1).find((n) => typeof n !== "string" || n.trim());
      if (next && typeof next !== "string" && next.tag === "table" && k.tag !== "table" && s.length <= 4) s.forEach((x) => (x.glue = true));
      all.push(...s);
    }
    flush();
    return all;
  }

  async function block(e: El, w: number, up: Style): Promise<Slice[]> {
    const st = styleOf(e, up), [mt, , mb] = sides(e.css, "margin"), [pt, pr, pb, pl0] = sides(e.css, "padding");
    if (e.tag === "table") return [...(mt ? [blank(mt)] : []), ...await table(e, w, st), ...(mb ? [blank(mb)] : [])];
    const own = num(e.css.width) || w, pl = pl0, bg = fill(e.css), top = line(e.css, "top"), bottom = line(e.css, "bottom");
    let inner = (await flow(e.kids, own - pl - pr, st)).map((s) => (pl ? shift(s, pl) : s));
    if (e.tag === "li" && inner[0]) {
      const first = inner[0];
      inner = [{ ...first, draw: (x, y) => { doc.circle(x - 8, y + first.h / 2, 1.5).fill(st.color); first.draw(x, y); } }, ...inner.slice(1)];
    }
    const least = Math.max(num(e.css["min-height"]), num(e.css.height)) - pt - pb;
    if (high(inner) < least) inner.push(blank(least - high(inner)));
    const wrap = (s: Slice[]) => [...(mt ? [blank(mt)] : []), ...s, ...(mb ? [blank(mb)] : [])];
    // A coloured strip stays whole; a coloured block longer than that can go on over the next page.
    if (bg && high(inner) > 200) inner = [blank(pt), ...inner, blank(pb)].filter((s) => s.h).map((s) => ({ ...s, blank: false, draw: (x: number, y: number) => { doc.rect(x, y, own, s.h + 0.3).fill(bg); s.draw(x, y); } }));
    else if (bg) {
      const h = high(inner) + pt + pb;
      return wrap([{ h, draw: (x, y) => { doc.rect(x, y, own, h).fill(bg); stack(inner, x, y + pt); } }]);
    }
    const edge = (b: { w: number; color: string }): Slice => ({ h: b.w, draw: (x, y) => rule(b, x, y + b.w / 2, x + own, y + b.w / 2) });
    const gaps = !(bg && high(inner) > 200);
    return wrap([...(top ? [edge(top)] : []), ...(pt && gaps ? [blank(pt)] : []), ...inner, ...(pb && gaps ? [blank(pb)] : []), ...(bottom ? [edge(bottom)] : [])]);
  }

  // ---------- tables ----------
  type Cell = { e: El; st: Style; span: number; pad: number[] };
  /** The narrowest a content can be (its longest word) and how wide it would like to be. */
  function want(kids: (El | string)[], st: Style): [number, number] {
    let min = 0, max = 0, run: (El | string)[] = [];
    const flush = () => {
      let line = 0;
      for (const u of units(run, st)) {
        if (!u) { max = Math.max(max, line); line = 0; continue; }
        const uw = unitW(u);
        min = Math.max(min, st.nowrap ? 0 : Math.min(uw, 130)); line += u.gap + uw;
      }
      max = Math.max(max, line);
      if (st.nowrap) min = Math.max(min, line);
      run = [];
    };
    for (const k of kids) {
      if (typeof k !== "string" && hidden(k)) continue;
      if (isBlock(k)) { flush(); const [a, b] = want(k.kids, styleOf(k, st)); min = Math.max(min, a); max = Math.max(max, b); } else run.push(k);
    }
    flush();
    return [min, max];
  }

  async function columns(rows: Cell[][], w: number): Promise<number[]> {
    const n = Math.max(...rows.map((r) => r.reduce((t, c) => t + c.span, 0)));
    const min = Array(n).fill(0), max = Array(n).fill(0), set: (number | null)[] = Array(n).fill(null);
    for (const r of rows) {
      await breathe();
      let at = 0;
      for (const c of r) {
        if (c.span === 1) {
          const [a, b] = want(c.e.kids, c.st), pad = c.pad[1] + c.pad[3];
          min[at] = Math.max(min[at], a + pad); max[at] = Math.max(max[at], b + pad);
          const v = c.e.css.width;
          if (v) set[at] = /%$/.test(v) ? (parseFloat(v) / 100) * w : num(v) || set[at];
        }
        at += c.span;
      }
    }
    const least = min.reduce((a, b) => a + b, 0);
    if (least >= w) return min.map((m) => (m / least) * w); // too many columns: long words are cut
    // The set columns get their width, the others share the rest by what they want; none is narrower than its longest word.
    const like = max.map((m, i) => Math.max(min[i], set[i] ?? m));
    const free = like.map((_, i) => set[i] === null), rest = w - like.reduce((t, x, i) => t + (free[i] ? 0 : x), 0);
    const freeMin = min.reduce((t, x, i) => t + (free[i] ? x : 0), 0), freeLike = like.reduce((t, x, i) => t + (free[i] ? x : 0), 0);
    if (free.some(Boolean) && rest >= freeMin) {
      if (rest >= freeLike) return like.map((x, i) => (free[i] ? (freeLike ? (x / freeLike) * rest : rest / free.filter(Boolean).length) : x));
      // Short columns (dates, names, numbers) keep one line; the long texts share what is left.
      const wide = new Set(like.map((_, i) => i).filter((i) => free[i]));
      let left = rest;
      for (let more = true; more; ) {
        more = false;
        for (const i of wide) {
          const others = [...wide].reduce((t, j) => t + (j === i ? 0 : min[j]), 0);
          if (like[i] <= left / wide.size && left - like[i] >= others) { wide.delete(i); left -= like[i]; more = true; }
        }
      }
      const wideMin = [...wide].reduce((t, i) => t + min[i], 0), wideLike = [...wide].reduce((t, i) => t + like[i], 0);
      const k = (left - wideMin) / (wideLike - wideMin || 1);
      return like.map((x, i) => (wide.has(i) ? min[i] + (x - min[i]) * k : x));
    }
    const total = like.reduce((a, b) => a + b, 0);
    if (total <= w) return like.map((x) => (x / total) * w);
    const k = (w - least) / (total - least || 1);
    return like.map((x, i) => min[i] + (x - min[i]) * k);
  }

  type Box = { css: Css; w: number; pad: number[]; body: Slice[] };
  function rowSlice(cells: Box[], least = 0): Slice {
    const h = Math.max(least, ...cells.map((c) => high(c.body) + c.pad[0] + c.pad[2]));
    return {
      h,
      draw: (x0, y) => {
        let x = x0;
        for (const c of cells) { const bg = fill(c.css); if (bg) doc.rect(x, y, c.w, h).fill(bg); x += c.w; }
        x = x0;
        for (const c of cells) {
          const spare = h - high(c.body) - c.pad[0] - c.pad[2], va = c.css["vertical-align"];
          rule(line(c.css, "top"), x, y, x + c.w, y); rule(line(c.css, "bottom"), x, y + h, x + c.w, y + h);
          rule(line(c.css, "left"), x, y, x, y + h); rule(line(c.css, "right"), x + c.w, y, x + c.w, y + h);
          stack(c.body, x + c.pad[3], y + c.pad[0] + (va === "top" ? 0 : va === "bottom" ? spare : spare / 2));
          x += c.w;
        }
      },
      // A row higher than the page (a very long note) goes on over the next page.
      split: (room) => {
        const cut = cells.map((c) => { let n = 0, t = c.pad[0] + c.pad[2]; while (n < c.body.length && t + c.body[n].h <= room) t += c.body[n++].h; return n; });
        if (!cut.some((n) => n > 0) || cells.every((c, i) => cut[i] >= c.body.length)) return null;
        return [rowSlice(cells.map((c, i) => ({ ...c, css: { ...c.css, "vertical-align": "top" }, body: c.body.slice(0, cut[i]) }))), rowSlice(cells.map((c, i) => ({ ...c, css: { ...c.css, "vertical-align": "top" }, body: c.body.slice(cut[i]) })))];
      },
    };
  }

  async function table(e: El, w: number, st: Style): Promise<Slice[]> {
    const rows: { r: El; st: Style; head: boolean }[] = [];
    const collect = (p: El, ps: Style, head: boolean) => {
      for (const k of p.kids) {
        if (typeof k === "string" || hidden(k)) continue;
        if (k.tag === "tr") rows.push({ r: k, st: styleOf(k, ps), head: head || k.kids.every((c) => typeof c === "string" || c.tag === "th") });
        else if (["thead", "tbody", "tfoot"].includes(k.tag)) collect(k, styleOf(k, ps), k.tag === "thead");
      }
    };
    collect(e, st, false);
    const cells = rows.map(({ r, st: rs }) => r.kids.filter((c): c is El => typeof c !== "string" && (c.tag === "td" || c.tag === "th") && !hidden(c))
      .map((c): Cell => ({ e: c, st: styleOf(c, rs), span: Math.max(1, Number(c.attrs.colspan) || 1), pad: sides(c.css, "padding") })));
    if (!cells.some((c) => c.length)) return [];
    const cols = await columns(cells, w);
    const all: Slice[] = [];
    let heads = 0;
    while (heads < rows.length - 1 && rows[heads].head) heads++;
    for (let i = 0; i < rows.length; i++) {
      await breathe();
      let at = 0, least = 0;
      const boxes: Box[] = [];
      for (const c of cells[i]) {
        const cw = cols.slice(at, at + c.span).reduce((a, b) => a + b, 0);
        at += c.span; least = Math.max(least, num(c.e.css.height));
        boxes.push({ css: c.e.css, w: cw, pad: c.pad, body: await flow(c.e.kids, cw - c.pad[1] - c.pad[3], c.st) });
      }
      const s = rowSlice(boxes, least);
      all.push(i < heads ? { ...s, glue: true } : { ...s, head: all.slice(0, heads) });
    }
    return all;
  }

  // ---------- the pages ----------
  const slices = await flow(parseDoc(html).kids, W, { size: 9, lead: 1.25, bold: false, italic: false, under: false, nowrap: false, color: "#111111", align: "left" });
  let y = TOP, fresh = true;
  const next = (s: Slice) => {
    doc.addPage(); y = TOP; fresh = true;
    for (const h of s.head || []) { h.draw(M, y); y += h.h; }
  };
  for (let i = 0; i < slices.length; i++) {
    await breathe();
    let s = slices[i];
    if (s.blank && fresh) continue;
    let need = s.h;
    for (let j = i; slices[j].glue && slices[j + 1]; j++) need += slices[j + 1].h;
    if (need > (BOTTOM - TOP) * 0.9) need = s.h;
    // A row longer than a page starts right here, not on a page of its own.
    if (y + need > BOTTOM && !fresh && !(s.blank && !s.glue) && !(s.split && s.h > (BOTTOM - TOP) * 0.9)) next(s);
    while (y + s.h > BOTTOM && s.split) {
      const parts = s.split(BOTTOM - y);
      if (!parts) { if (fresh) break; next(s); fresh = true; continue; }
      parts[0].draw(M, y);
      const head = s.head;
      s = { ...parts[1], head };
      next(s);
    }
    s.draw(M, y);
    y += s.h; fresh = false;
  }

  const pages = doc.bufferedPageRange().count, small: Style = { size: 7, lead: 1.25, bold: false, italic: false, under: false, nowrap: false, color: "#6b6880", align: "left" };
  for (let i = 0; i < pages && (o.footer || pages > 1); i++) {
    doc.switchToPage(i);
    rule({ w: 0.6, color: "#e3e1ee" }, M, PH - 34, PW - M, PH - 34);
    if (o.footer) lines(units([o.footer], small), W - 90, small)[0]?.draw(M, PH - 30);
    lines(units([`Page ${i + 1} of ${pages}`], small), 80, { ...small, align: "right" })[0].draw(PW - M - 80, PH - 30);
  }
  doc.end();
  return done;
}
