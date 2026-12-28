"use client";
// Ask AI: a chat about the company's data. Answers come from /api/ai (Gemini + read-only lookups). Links in an answer
// open the app's pages and PDFs; only links inside this app are made clickable.
import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic, RefreshCw, SendHorizontal, Sparkles, Square } from "lucide-react";
import { Answer, DocFan, VisualBlock, WebSources, type AiReply } from "@/components/AiAnswer";
import { micInUse } from "@/components/voice";
import type { GeminiStatus } from "@/lib/ai";

type Msg = AiReply & { role: "user" | "assistant"; err?: boolean };
const EXAMPLES = [
  "What is waiting today?",
  "Which LPOs are not paid yet?",
  "How much cement do we have in each store?",
  "How much did we spend this month, by supplier?",
  "Show the last 5 requests with their PDFs",
];

export default function AskAi({ ready, status: first }: { ready: boolean; status: GeminiStatus }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(first);
  const [checking, setChecking] = useState(false);
  const [listening, setListening] = useState(false);
  const [hasMic, setHasMic] = useState(false);
  const rec = useRef<any>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { setHasMic(!!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)); }, []);
  useEffect(() => { if (msgs.length) end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, busy]);

  async function ask(q: string) {
    const t = q.trim();
    if (!t || busy) return;
    const next: Msg[] = [...msgs, { role: "user", text: t }];
    setMsgs(next); setText(""); setBusy(true);
    try {
      const res = await fetch("/api/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: next.filter((m) => !m.err).map(({ role, text }) => ({ role, text })) }) });
      const out = await res.json().catch(() => ({ ok: false, message: "No answer. Try again." }));
      setMsgs((m) => [...m, out.ok ? { role: "assistant", text: out.answer, docs: out.docs, visual: out.visual, web: out.web } : { role: "assistant", text: out.message, err: true }]);
    } catch {
      setMsgs((m) => [...m, { role: "assistant", text: "No connection. Check the internet and try again.", err: true }]);
    } finally { setBusy(false); }
  }

  async function check() {
    setChecking(true);
    try {
      const out = await (await fetch("/api/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ check: true }) })).json();
      if (out?.status) setStatus(out.status);
    } catch { /* keep the old status */ } finally { setChecking(false); }
  }

  function mic() {
    if (listening) { rec.current?.stop(); return; }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    const r = new SR();
    r.lang = "en-US"; r.interimResults = true; r.continuous = false;
    let said = "";
    r.onresult = (e: any) => { said = Array.from(e.results).map((x: any) => x[0].transcript).join(" "); setText(said); };
    r.onend = () => { setListening(false); micInUse(false); if (said.trim()) void ask(said); };
    r.onerror = () => setListening(false);
    rec.current = r; setListening(true); micInUse(true);
    setTimeout(() => { try { r.start(); } catch { setListening(false); micInUse(false); } }, 150); // the wake word lets go of the microphone first
  }

  const dot = status.state === "ok" ? "bg-emerald-500" : status.state === "off" ? "bg-slate-400" : "bg-rose-500";
  return (
    <section className="overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-slate-900/10" aria-labelledby="ask-h">
      <div className="flex flex-wrap items-center gap-3 bg-gradient-to-br from-indigo-600 to-violet-600 px-4 py-4 text-white sm:px-5">
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-white/15 ring-1 ring-white/30"><Sparkles className="size-6" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <h2 id="ask-h" className="text-lg font-semibold">Ask AI</h2>
          <p className="text-sm text-indigo-100">Reads requests, stock, LPOs, invoices, payments and deliveries. It cannot change anything.</p>
        </div>
        <button type="button" onClick={check} disabled={checking} className="inline-flex min-h-10 items-center gap-2 rounded-full bg-white/15 px-3 text-sm font-medium ring-1 ring-white/30 hover:bg-white/25" aria-label="Test the Gemini connection again">
          <span className={`size-2.5 rounded-full ${dot}`} aria-hidden />
          {checking ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
          {status.state === "ok" ? "Gemini connected" : status.state === "off" ? "Gemini not set" : "Gemini not working"}
        </button>
      </div>

      <div className="space-y-3 px-4 py-4 sm:px-5" aria-live="polite">
        {!ready ? (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">{status.message}</p>
        ) : !msgs.length ? (
          <div className="space-y-2">
            <p className="text-sm text-slate-600">Ask in your own words, for example:</p>
            <div className="flex flex-wrap gap-2">
              {EXAMPLES.map((e) => <button key={e} type="button" onClick={() => ask(e)} className="min-h-10 rounded-full bg-indigo-50 px-3 py-2 text-left text-sm text-indigo-800 ring-1 ring-indigo-200 hover:bg-indigo-100">{e}</button>)}
            </div>
          </div>
        ) : null}
        {msgs.map((m, i) => (
          <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[92%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed ${m.role === "user" ? "rounded-br-md bg-indigo-600 text-white" : m.err ? "rounded-bl-md bg-rose-50 text-rose-900 ring-1 ring-rose-200" : "rounded-bl-md bg-slate-50 text-slate-800 ring-1 ring-slate-900/10"}`}>
              {m.role === "user" || m.err ? <p className="whitespace-pre-line">{m.text}</p> : (
                <div className="space-y-4">
                  <Answer text={m.text} />
                  {m.docs?.length ? <DocFan docs={m.docs} onOpen={(d) => window.open(d.view, "_blank", "noopener")} /> : m.visual ? <VisualBlock visual={m.visual} /> : null}
                  {m.web && <WebSources web={m.web} />}
                </div>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <div className="flex justify-start" role="status">
            <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md bg-slate-50 px-4 py-3 text-sm text-slate-500 ring-1 ring-slate-900/10"><LoaderCircle className="size-4 animate-spin" aria-hidden />Looking it up…</div>
          </div>
        )}
        <div ref={end} />
      </div>

      {ready && (
        <form onSubmit={(e) => { e.preventDefault(); void ask(text); }} data-keep="off" className="flex items-end gap-2 border-t border-slate-900/5 bg-slate-50/60 px-3 py-3 sm:px-4">
          {hasMic && (
            <button type="button" onClick={mic} disabled={busy} aria-pressed={listening} aria-label={listening ? "Stop listening" : "Ask by voice"}
              className={`grid size-12 shrink-0 place-items-center rounded-full text-white shadow-sm disabled:opacity-50 ${listening ? "animate-pulse bg-rose-600" : "bg-indigo-600 hover:bg-indigo-700"}`}>
              {listening ? <Square className="size-5" aria-hidden /> : <Mic className="size-6" aria-hidden />}
            </button>
          )}
          <label htmlFor="ask-text" className="sr-only">Your question</label>
          <textarea id="ask-text" rows={1} value={text} onChange={(e) => setText(e.target.value)} placeholder={listening ? "Listening…" : "Ask a question…"}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(text); } }}
            className="input min-h-12 flex-1 resize-none rounded-2xl py-3 text-base" />
          <button type="submit" disabled={!text.trim() || busy} className="grid size-12 shrink-0 place-items-center rounded-full bg-slate-900 text-white disabled:opacity-40" aria-label="Ask">
            <SendHorizontal className="size-5" aria-hidden />
          </button>
        </form>
      )}
    </section>
  );
}
