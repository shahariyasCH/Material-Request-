"use client";
// The AI agent for Owner/Admin: a round orb at the bottom right of every page. Tap it, or say "Madar Alwadi" when the
// wake word is on, and it opens over the page: ask by voice or typing, it answers aloud, and shows the documents and
// figures. The wake word only works while the app is open on the screen: phones do not let a web app listen otherwise.
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Dialog } from "radix-ui";
import { ChevronLeft, ChevronRight, Ear, EarOff, Mic, SendHorizontal, Volume2, VolumeX, X } from "lucide-react";
import { Answer, DocFan, DocViewer, spokenPart, VisualBlock, WebSources, type AiReply } from "@/components/AiAnswer";
import { canSpeak, hush, MIC_EVENT, recognitionClass, sayAndWait, voiceLang, type Recognition } from "@/components/voice";
import { AGENT_NAME } from "@/lib/shared";
import { heardName } from "@/lib/wake";
import type { DocCard } from "@/lib/ai";

type State = "" | "listen" | "think" | "speak";
type Turn = { q: string; a?: AiReply; err?: string };
const EXAMPLES = ["Show today's LPOs", "What is waiting now?", "Which LPOs are not paid yet?", "How much did we spend this month, by supplier?", "Who has our tools?", "How many cement bags for 10 cubic metres of concrete?"];
const STOP = /^(stop|stop listening|end|exit|close|bye|goodbye|thank you|thanks|no|nothing)\W*$/i;
const BLOCKED = "\u0000blocked";
const MIC_HELP = "The microphone is blocked. Allow the microphone for this site in the phone or browser settings, or type instead.";

function Orb({ state, className }: { state: State; className: string }) {
  return <span className={`orb block ${className}`} data-state={state || "idle"} aria-hidden><span className="orb-wave one" /><span className="orb-wave two" /></span>;
}

export default function AgentOrb({ name }: { name: string }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [at, setAt] = useState(0);
  const [live, setLive] = useState("");
  const [text, setText] = useState("");
  const [voice, setVoice] = useState(true);
  const [wake, setWake] = useState(false);
  const [note, setNote] = useState("");
  const [doc, setDoc] = useState<DocCard | null>(null);
  const [hasMic, setHasMic] = useState(false);
  const [micTaken, setMicTaken] = useState(false);
  const run = useRef(0); // a new number stops whatever was going on before
  const rec = useRef<Recognition | null>(null);
  const turnsRef = useRef<Turn[]>([]);
  const voiceRef = useRef(true);
  voiceRef.current = voice;
  const first = name.split(/\s+/)[0];

  useEffect(() => {
    setHasMic(!!recognitionClass());
    setVoice(localStorage.getItem("mr-agent-voice") !== "off");
    setWake(!!recognitionClass() && localStorage.getItem("mr-agent-wake") === "on");
    if (canSpeak()) window.speechSynthesis.getVoices();
    const mic = (e: Event) => setMicTaken(!!(e as CustomEvent).detail);
    window.addEventListener(MIC_EVENT, mic);
    return () => { window.removeEventListener(MIC_EVENT, mic); run.current++; rec.current?.abort(); hush(); };
  }, []);

  /** Stops listening, speaking and waiting. */
  const halt = useCallback(() => { const id = ++run.current; rec.current?.abort(); rec.current = null; hush(); setState(""); setLive(""); return id; }, []);
  const close = useCallback(() => { halt(); setOpen(false); setDoc(null); setNote(""); }, [halt]);
  // A link in an answer opened a page: step aside and show it.
  useEffect(() => { close(); }, [path, close]);

  const listenOnce = useCallback((): Promise<string> => new Promise((resolve) => {
    const C = recognitionClass();
    if (!C) { resolve(""); return; }
    const r = new C();
    r.lang = voiceLang(); r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    let said = "", blocked = false;
    r.onresult = (e: any) => { said = Array.from(e.results as ArrayLike<any>).map((x) => x[0].transcript).join(" "); setLive(said); };
    r.onerror = (e: any) => { if (e?.error === "not-allowed" || e?.error === "service-not-allowed") blocked = true; };
    r.onend = () => { if (rec.current === r) rec.current = null; resolve(blocked ? BLOCKED : said.trim()); };
    rec.current = r;
    try { r.start(); } catch { rec.current = null; resolve(""); }
  }), []);

  /** One question. Resolves to what should be read aloud, or null when it was stopped. */
  const ask = useCallback(async (q: string, id: number): Promise<string | null> => {
    const history = turnsRef.current.filter((t) => t.a).slice(-5).flatMap((t) => [{ role: "user", text: t.q }, { role: "assistant", text: t.a!.text }]);
    const put = (t: Turn) => {
      const list = [...turnsRef.current.filter((x) => x.a || x.err), t].slice(-30);
      turnsRef.current = list; setTurns(list); setAt(list.length - 1);
    };
    setState("think"); setLive(""); setNote(""); setDoc(null);
    put({ q });
    const finish = (t: Turn) => { turnsRef.current = [...turnsRef.current.slice(0, -1), t]; setTurns(turnsRef.current); };
    try {
      const res = await fetch("/api/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [...history, { role: "user", text: q }] }) });
      const out = await res.json().catch(() => ({ ok: false, message: "No answer. Try again." }));
      if (run.current !== id) return null;
      if (!out.ok) { finish({ q, err: out.message }); return out.message; }
      finish({ q, a: { text: out.answer, docs: out.docs || [], visual: out.visual, web: out.web } });
      return spokenPart(out.answer);
    } catch {
      if (run.current !== id) return null;
      finish({ q, err: "No connection. Check the internet and try again." });
      return "No connection.";
    }
  }, []);

  /** Listen, answer aloud, listen again, until it goes quiet or the person says stop. */
  const converse = useCallback(async (said = "", greet = "") => {
    const id = halt();
    const alive = () => run.current === id;
    setNote("");
    if (greet && !said && voiceRef.current) { setState("speak"); await sayAndWait(greet); if (!alive()) return; }
    for (;;) {
      if (!said) {
        if (!recognitionClass()) break;
        setState("listen"); setLive("");
        said = await listenOnce();
        if (!alive()) return;
        if (said === BLOCKED) { setNote(MIC_HELP); break; }
        if (!said) break;
      }
      said = heardName(said) || said;
      if (STOP.test(said)) break;
      const aloud = await ask(said, id);
      if (aloud === null || !alive()) return;
      if (voiceRef.current && aloud) { setState("speak"); await sayAndWait(aloud); if (!alive()) return; }
      said = "";
    }
    setState(""); setLive("");
  }, [ask, halt, listenOnce]);

  async function typed(q: string) {
    const t = q.trim();
    if (!t || state === "think") return;
    const id = halt();
    setText("");
    await ask(t, id);
    if (run.current === id) setState("");
  }

  function orbTap() {
    if (state === "listen") { rec.current?.stop(); return; }
    if (state === "think") return;
    void converse();
  }
  function start() {
    setOpen(true);
    if (hasMic) void converse();
  }

  // ---------- the wake word ----------
  const listening = wake && hasMic && state === "" && !micTaken && !path.endsWith("/chat");
  useEffect(() => {
    if (!listening) return;
    const C = recognitionClass();
    if (!C) return;
    let on = true, quick = 0, began = 0, latest = "";
    let r: Recognition | null = null;
    let again: ReturnType<typeof setTimeout> | undefined, settle: ReturnType<typeof setTimeout> | undefined;
    const woke = () => {
      const rest = heardName(latest);
      if (!on || rest === null) return;
      on = false; clearTimeout(again); r?.abort();
      setOpen(true);
      void converse(rest, `Yes, ${first}. How can I help?`);
    };
    const begin = () => {
      if (!on || document.hidden) return;
      r = new C();
      r.lang = voiceLang(); r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
      began = Date.now(); latest = "";
      r.onresult = (e: any) => {
        latest = Array.from(e.results as ArrayLike<any>).slice(-3).map((x) => x[0].transcript).join(" ");
        // The name was heard: wait until they stop talking, so a question said in the same breath is taken too.
        if (heardName(latest) !== null) { clearTimeout(settle); settle = setTimeout(woke, 1100); }
      };
      r.onerror = (e: any) => {
        if (e?.error === "not-allowed" || e?.error === "service-not-allowed") { on = false; setWake(false); localStorage.setItem("mr-agent-wake", "off"); setNote(MIC_HELP); }
      };
      r.onend = () => {
        r = null;
        if (!on) return;
        if (heardName(latest) !== null) { clearTimeout(settle); woke(); return; }
        quick = Date.now() - began < 1500 ? Math.min(quick + 1, 6) : 0; // no internet: try less and less often
        again = setTimeout(begin, 300 + quick * quick * 800);
      };
      try { r.start(); } catch { r = null; again = setTimeout(begin, 3000); }
    };
    const seen = () => { if (document.hidden) { clearTimeout(again); r?.abort(); } else if (!r) { clearTimeout(again); begin(); } };
    document.addEventListener("visibilitychange", seen);
    begin();
    return () => { on = false; clearTimeout(again); clearTimeout(settle); document.removeEventListener("visibilitychange", seen); r?.abort(); };
  }, [listening, converse, first]);

  function toggleWake() { const v = !wake; setWake(v); setNote(""); localStorage.setItem("mr-agent-wake", v ? "on" : "off"); }
  function toggleVoice() { const v = !voice; setVoice(v); localStorage.setItem("mr-agent-voice", v ? "on" : "off"); if (!v && state === "speak") hush(); }

  if (path.endsWith("/chat")) return null; // the chat helpers have their own orb and microphone

  const turn = turns[at];
  const status = state === "listen" ? live || "Listening…" : state === "think" ? "Looking it up…" : state === "speak" ? "Tap the orb to interrupt" : note || (turn ? (hasMic ? "Tap the orb to ask again" : "") : `Hello ${first}. Ask me anything.`);
  const pill = "inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-3.5 text-sm font-medium text-slate-700 ring-1 ring-slate-900/10 hover:bg-slate-50";
  return (
    <Dialog.Root modal={false} open={open} onOpenChange={(o) => (o ? start() : close())}>
      {!open && (
        <Dialog.Trigger className="agent-fab no-print" aria-label={`Ask ${AGENT_NAME} AI`}>
          <Orb state="" className="size-16" />
          {listening && <span className="absolute top-0 right-0 size-4 rounded-full bg-emerald-500 ring-2 ring-white" title="Listening for “Madar Alwadi”" />}
        </Dialog.Trigger>
      )}
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined} onOpenAutoFocus={(e) => e.preventDefault()} onEscapeKeyDown={(e) => { if (doc) { e.preventDefault(); setDoc(null); } }} className="agent-stage no-print">
          <header className="flex items-center gap-2 px-3 py-3 sm:px-5">
            <Dialog.Title className="mr-auto truncate rounded-full bg-indigo-700 px-4 py-2 text-base font-semibold text-white">{AGENT_NAME} AI</Dialog.Title>
            {hasMic && <button type="button" onClick={toggleWake} aria-pressed={wake} aria-label="Wake word: Madar Alwadi" className={pill}>{wake ? <Ear className="size-5 text-emerald-600" aria-hidden /> : <EarOff className="size-5" aria-hidden />}<span className="hidden sm:inline">{wake ? "Say “Madar Alwadi”: on" : "Say “Madar Alwadi”: off"}</span></button>}
            <button type="button" onClick={toggleVoice} aria-pressed={voice} aria-label="Read answers aloud" className={pill}>{voice ? <Volume2 className="size-5 text-emerald-600" aria-hidden /> : <VolumeX className="size-5" aria-hidden />}<span className="hidden sm:inline">{voice ? "Voice on" : "Voice off"}</span></button>
            <Dialog.Close aria-label="Close" className="grid size-11 shrink-0 place-items-center rounded-full bg-white text-slate-700 ring-1 ring-slate-900/10"><X className="size-5" aria-hidden /></Dialog.Close>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 sm:px-6">
            <div className={`mx-auto flex max-w-5xl flex-col items-center ${turn ? "" : "min-h-full justify-center"}`}>
              <button type="button" onClick={orbTap} disabled={!hasMic} aria-label={state === "listen" ? "Stop listening" : state === "speak" ? "Interrupt and talk" : "Talk"} className="orb-halo mt-4 rounded-full" data-state={state || "idle"}>
                <Orb state={state} className={turn ? "size-28" : "size-44 sm:size-52"} />
              </button>
              <p role="status" className={`max-w-xl text-center ${turn ? "mt-6" : "mt-12"} ${note ? "text-base text-rose-700" : turn ? "text-base text-slate-600" : "font-display text-2xl text-slate-900 sm:text-3xl"}`}>{status}</p>
              {!hasMic && !turn && <p className="mt-2 text-center text-sm text-slate-600">This browser has no voice typing. Type your question below.</p>}

              {!turn ? (
                <ul className="mt-7 flex max-w-2xl flex-wrap justify-center gap-2">
                  {EXAMPLES.map((e) => <li key={e}><button type="button" onClick={() => typed(e)} className="min-h-11 rounded-full bg-white px-4 py-2 text-left text-sm text-slate-800 ring-1 ring-slate-900/10 hover:bg-indigo-50">{e}</button></li>)}
                </ul>
              ) : (
                <div className="mt-5 w-full space-y-6">
                  <div className="flex items-center justify-center gap-2">
                    {turns.length > 1 && <button type="button" onClick={() => setAt(at - 1)} disabled={at === 0} aria-label="Earlier question" className="grid size-11 shrink-0 place-items-center rounded-full text-slate-600 disabled:opacity-30"><ChevronLeft className="size-6" aria-hidden /></button>}
                    <h2 className="text-center text-xl font-semibold text-balance text-slate-900">{turn.q}</h2>
                    {turns.length > 1 && <button type="button" onClick={() => setAt(at + 1)} disabled={at === turns.length - 1} aria-label="Later question" className="grid size-11 shrink-0 place-items-center rounded-full text-slate-600 disabled:opacity-30"><ChevronRight className="size-6" aria-hidden /></button>}
                  </div>
                  {turn.err && <p className="mx-auto max-w-2xl rounded-2xl bg-rose-50 px-4 py-3 text-rose-900 ring-1 ring-rose-200">{turn.err}</p>}
                  {turn.a && !!turn.a.docs?.length && <DocFan key={at} docs={turn.a.docs} onOpen={(d) => { hush(); setDoc(d); }} />}
                  {turn.a && (
                    <div className="mx-auto max-w-2xl space-y-5" aria-live="polite">
                      <div className="rounded-3xl bg-white px-5 py-4 text-base leading-relaxed text-slate-800 shadow-sm ring-1 ring-slate-900/10"><Answer text={turn.a.text} /></div>
                      {turn.a.visual && !turn.a.docs?.length && <VisualBlock visual={turn.a.visual} />}
                      {turn.a.web && <WebSources web={turn.a.web} />}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <form onSubmit={(e) => { e.preventDefault(); void typed(text); }} data-keep="off" className="mx-auto flex w-full max-w-3xl items-end gap-2 px-3 pt-2 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-5">
            {hasMic && <button type="button" onClick={orbTap} disabled={state === "think"} aria-label={state === "listen" ? "Stop listening" : "Ask by voice"} className={`grid size-12 shrink-0 place-items-center rounded-full text-white disabled:opacity-50 ${state === "listen" ? "bg-rose-600" : "bg-indigo-700"}`}><Mic className="size-6" aria-hidden /></button>}
            <label htmlFor="agent-text" className="sr-only">Your question</label>
            <textarea id="agent-text" rows={1} value={text} onFocus={() => { if (state === "listen") halt(); }} onChange={(e) => setText(e.target.value)} placeholder="Type a question…"
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void typed(text); } }} className="input min-h-12 flex-1 resize-none rounded-3xl py-3 text-base" />
            <button type="submit" disabled={!text.trim() || state === "think"} aria-label="Ask" className="grid size-12 shrink-0 place-items-center rounded-full bg-slate-900 text-white disabled:opacity-40"><SendHorizontal className="size-5" aria-hidden /></button>
          </form>
          {doc && <DocViewer doc={doc} onClose={() => setDoc(null)} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
