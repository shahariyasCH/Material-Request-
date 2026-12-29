"use client";
// How an AI answer is shown: the text (a small markdown subset), the documents it is about as pictures of the real
// papers, a simple chart of the figures, and the web pages used. Used by the agent (AgentOrb) and Ask AI (AskAi).
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ExternalLink, FileDown, TriangleAlert, X } from "lucide-react";
import type { DocCard, Visual, WebResult } from "@/lib/ai";

export type AiReply = { text: string; docs?: DocCard[]; visual?: Visual | null; web?: WebResult | null };

/** One of the app's PDFs is saved with one tap; any other file (an uploaded photo or invoice) opens beside the app. */
const saveLink = (href: string) => (href.startsWith("/api/pdf/") ? { href: `${href}${href.includes("?") ? "&" : "?"}dl=1` } : { href, target: "_blank", rel: "noopener" });

/** One line of an answer: **bold** and [label](/path) links. Only links inside this app are made clickable. */
function Inline({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[3]) out.push(<b key={k++}>{m[3]}</b>);
    else {
      const href = m[2];
      const inside = href.startsWith("/") && !href.startsWith("//");
      if (!inside) out.push(m[1]);
      else if (href.startsWith("/api/")) out.push(<a key={k++} {...saveLink(href)} className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100"><FileDown className="size-3.5" aria-hidden />{m[1]}</a>);
      else out.push(<Link key={k++} href={href} className="font-medium text-indigo-700 underline underline-offset-2">{m[1]}</Link>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** Paragraphs, "- " / "* " / "1. " lists, ### headings. */
export function Answer({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = () => { if (list.length) { blocks.push(<ul key={blocks.length} className="ml-5 list-disc space-y-1">{list.map((l, i) => <li key={i}><Inline text={l} /></li>)}</ul>); list = []; } };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) { list.push(item[1]); continue; }
    flush();
    if (!line.trim()) continue;
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    blocks.push(h ? <p key={blocks.length} className="font-semibold text-slate-900"><Inline text={h[1]} /></p> : <p key={blocks.length}><Inline text={line} /></p>);
  }
  flush();
  return <div className="space-y-2">{blocks}</div>;
}

/** What is read aloud: the opening of the answer, without links and marks. */
export function spokenPart(text: string): string {
  const plain = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*#_`]/g, "");
  const first = plain.split("\n").map((l) => l.trim()).find((l) => l && !/^([-•]|\d+[.)])\s/.test(l)) || "Here is what I found.";
  if (first.length <= 260) return first;
  const cut = first.slice(0, 260), stop = cut.lastIndexOf(". ");
  return stop > 60 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}.`;
}

const KIND: Record<DocCard["kind"], string> = { po: "LPO", request: "Request", grn: "Delivery", gin: "Issue to site" };
const plain = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The real document, drawn small: a page inside a frame (no scripts run in it), scaled to the width it is given. */
function Paper({ doc, className = "", live = false }: { doc: DocCard; className?: string; live?: boolean }) {
  const width = doc.kind === "request" ? 1140 : 860;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const o = new ResizeObserver(read);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const k = Math.min(size.w / width, 1.25);
  return (
    <div ref={box} className={`relative overflow-hidden bg-white ${className}`}>
      {size.w > 0 && (
        <iframe src={doc.view} title={`${KIND[doc.kind]} ${doc.number}`} loading="lazy" sandbox="allow-same-origin" tabIndex={live ? 0 : -1} aria-hidden={live ? undefined : true}
          className={`absolute top-0 border-0 ${live ? "" : "pointer-events-none"}`}
          style={{ width, height: size.h / k, transform: `scale(${k})`, transformOrigin: "0 0", left: Math.max(0, (size.w - width * k) / 2) }} />
      )}
    </div>
  );
}

/** The documents fan out in a row, each one the real paper. A tap opens it large. */
export function DocFan({ docs, onOpen }: { docs: DocCard[]; onOpen: (d: DocCard) => void }) {
  const mid = (docs.length - 1) / 2;
  return (
    <ul className="doc-fan" aria-label="Documents">
      {docs.map((d, i) => (
        <li key={`${d.kind}${d.id}`} className="doc-card" style={{ "--i": i, "--turn": `${docs.length > 1 ? ((i - mid) / Math.max(mid, 1)) * 4 : 0}deg`, "--drop": `${Math.abs(i - mid) / Math.max(mid, 1) * 14}px` } as React.CSSProperties}>
          <button type="button" onClick={() => onOpen(d)} aria-label={`Open ${KIND[d.kind]} ${d.number}`} className="block w-full overflow-hidden rounded-2xl bg-white text-left shadow-pop ring-1 ring-slate-900/10">
            <Paper doc={d} className="h-52 w-full border-b border-slate-900/10" />
            <span className="block space-y-0.5 px-3 py-2.5">
              <span className="block truncate text-sm font-semibold text-slate-900">{d.number}</span>
              <span className="block truncate text-sm text-slate-600">{d.title || KIND[d.kind]}</span>
              {d.amount != null && <span className="block text-sm font-semibold text-slate-900 tabular-nums">AED {money(d.amount)}</span>}
              {(d.status || d.date) && <span className="block truncate text-xs text-slate-500">{[d.status, d.date].filter(Boolean).join(" · ")}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One document, large. */
export function DocViewer({ doc, onClose }: { doc: DocCard; onClose: () => void }) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-[var(--page-bg)]" role="group" aria-label={`${KIND[doc.kind]} ${doc.number}`}>
      <div className="flex items-center gap-2 px-3 py-3 sm:px-5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-slate-900">{doc.number}</p>
          <p className="truncate text-sm text-slate-600">{[doc.title, doc.status].filter(Boolean).join(" · ")}</p>
        </div>
        <Link href={doc.page} className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-indigo-700 px-4 text-sm font-semibold text-white hover:bg-indigo-800">Open page</Link>
        <a {...saveLink(doc.pdf)} aria-label="Download the PDF" title="Download the PDF" className="grid size-11 shrink-0 place-items-center rounded-full bg-white text-indigo-700 ring-1 ring-slate-900/10"><FileDown className="size-5" aria-hidden /></a>
        <button type="button" autoFocus onClick={onClose} aria-label="Close the document" className="grid size-11 shrink-0 place-items-center rounded-full bg-white text-slate-700 ring-1 ring-slate-900/10"><X className="size-5" aria-hidden /></button>
      </div>
      <Paper doc={doc} live className="mx-auto min-h-0 w-full max-w-5xl flex-1 shadow-pop sm:rounded-t-2xl" />
    </div>
  );
}

export function VisualBlock({ visual }: { visual: Visual }) {
  const max = Math.max(...visual.rows.map((r) => r.value), 0.0001);
  const wrap = (href: string | undefined, className: string, inner: React.ReactNode) => (href ? <Link href={href} className={`${className} hover:ring-indigo-300`}>{inner}</Link> : <div className={className}>{inner}</div>);
  return (
    <section aria-label={visual.title}>
      <h3 className="mb-2 text-sm font-semibold text-slate-600">{visual.title}</h3>
      {visual.style === "tiles" ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {visual.rows.map((r, i) => (
            <li key={i} className="rise" style={{ "--i": i } as React.CSSProperties}>
              {wrap(r.href, "block h-full rounded-2xl bg-white px-4 py-3 ring-1 ring-slate-900/10", <>
                <span className="flex items-center gap-1.5 text-2xl font-semibold text-slate-900 tabular-nums">{plain(r.value)}{r.alert && <TriangleAlert className="size-4 text-amber-600" aria-label="Needs attention" />}</span>
                <span className="block text-sm break-words text-slate-700">{r.label}</span>
                {r.note && <span className="block text-xs text-slate-500">{r.note}</span>}
              </>)}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="space-y-2.5 rounded-2xl bg-white p-4 ring-1 ring-slate-900/10">
          {visual.rows.map((r, i) => (
            <li key={i}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-slate-800">{r.href ? <Link href={r.href} className="underline underline-offset-2">{r.label}</Link> : r.label}</span>
                <span className="shrink-0 font-semibold text-slate-900 tabular-nums">{visual.unit === "AED" ? `AED ${money(r.value)}` : plain(r.value)}</span>
              </div>
              <div className="mt-1 h-2.5"><div className="bar-grow h-full rounded-r bg-blue-600" style={{ width: `${Math.max(1, (r.value / max) * 100)}%`, "--i": i } as React.CSSProperties} /></div>
              {r.note && <p className="mt-0.5 truncate text-xs text-slate-500">{r.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Where an answer from the internet came from, with Google's own search suggestions (shown as Google gives them, no scripts). */
export function WebSources({ web }: { web: WebResult }) {
  if (!web.sources?.length && !web.suggestions) return null;
  return (
    <div className="space-y-2">
      {!!web.sources?.length && (
        <ul className="flex flex-wrap gap-2" aria-label="From the internet">
          {web.sources.map((s, i) => <li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-white px-3 text-sm text-indigo-700 ring-1 ring-slate-900/10"><ExternalLink className="size-3.5" aria-hidden />{s.title || "Web page"}</a></li>)}
        </ul>
      )}
      {web.suggestions && <iframe title="Google Search suggestions" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={web.suggestions} className="h-14 w-full border-0" />}
    </div>
  );
}
