"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AudioLines, CheckCircle2, LoaderCircle, Mic, RotateCcw, SendHorizontal, Square, Volume2, VolumeX, X } from "lucide-react";
import { chatConfirmAction } from "@/app/actions";
import { newKey } from "@/components/BusyFeedback";
import PdfButton from "@/components/PdfButton";
import { canSpeak, hush, recognitionClass, sayAndWait, utterance, voiceLang, type Recognition } from "@/components/voice";

type Mode = "request" | "receive" | "stock" | "lpo";
type Msg = { role: "user" | "assistant"; text: string; tone?: "err" | "done"; href?: string; form?: string };

/** The printed form's width: the request form is landscape, the LPO portrait. */
const formWidth = (src: string) => (src.startsWith("/print/po/") ? 820 : 1140);
/** The filled-in form (request or LPO) as a picture in the chat, scaled to fit; tap it to open the full form to print or save. */
function FormPreview({ src }: { src: string }) {
  const FORM_W = formWidth(src);
  const what = src.startsWith("/print/po/") ? "LPO" : "material request form";
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.3);
  const [h, setH] = useState(806);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => setScale(Math.min(1, el.clientWidth / FORM_W));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <figure className="w-full space-y-2">
      <div ref={box} className="relative w-full overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-slate-900/10" style={{ height: Math.round(h * scale) }}>
        <iframe src={`${src}?embed=1`} title={`The ${what}`} tabIndex={-1} aria-hidden
          onLoad={(e) => { const d = e.currentTarget.contentDocument; if (d?.body) setH(Math.min(2400, d.body.scrollHeight)); }}
          className="pointer-events-none absolute left-0 top-0 origin-top-left border-0" style={{ width: FORM_W, height: h, transform: `scale(${scale})` }} />
        <a href={src} target="_blank" rel="noopener" className="absolute inset-0" aria-label={`Open the ${what} to print or save`} />
      </div>
      <figcaption className="flex flex-wrap gap-2">
        <PdfButton href={src.replace("/print/", "/api/pdf/")} name={`the ${what}`} label="Download PDF" className="btn btn-sm btn-primary" />
        <a href={src} target="_blank" rel="noopener" className="btn btn-sm">Open the form to print</a>
      </figcaption>
    </figure>
  );
}
type Row = { label: string; value: string };

/** Reads a reply aloud with an English voice; does nothing where the phone has no speech. */
function speak(text: string) {
  if (!canSpeak()) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance(text));
}

/** Lines and list marks become pauses, so a summary is read like a person would read it. */
const forSpeech = (text: string) => text.split(/\n+/)
  .map((l) => l.replace(/^\s*-\s*/, "").replace(/, or press the button below/, "").trim())
  .filter((l) => l && !/^To add an item/.test(l)); // the tip stays on screen; aloud it is too long
/** Speaks line by line and resolves when it has finished (or after a safe time, as some phones never say they finished). */
async function speakAndWait(text: string, still: () => boolean) {
  if (!canSpeak()) return;
  for (const line of forSpeech(text)) {
    if (!still()) return;
    await sayAndWait(line);
  }
}

const OPENING: Record<Mode, string> = {
  request: "Hi. Tell me what you need: the items, how many, which site, and when.",
  receive: "Hi. Which delivery has arrived? Tell me the LPO number or the supplier.",
  stock: "Hi. Ask me about stock, or tell me a count or a change.",
  lpo: "Hi. Which request is the LPO for, which supplier, and the prices?",
};
const STOP_WORDS = /^(stop|stop listening|end|exit|close|bye|goodbye|cancel voice|thats all for now)\.?$/i;
const BLOCKED = "\u0000blocked";
type AssistState = "" | "listen" | "think" | "speak" | "paused";

export default function ChatAssistant(props: {
  mode: Mode; ready: boolean; intro: string; examples: string[]; manualHref: string; manualLabel: string; confirmLabel: string;
}) {
  const [msgs, setMsgs] = useState<Msg[]>([{ role: "assistant", text: props.intro }]);
  const [draft, setDraft] = useState<unknown>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [canConfirm, setCanConfirm] = useState(false);
  const [quick, setQuick] = useState<{ label: string; say: string }[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"" | "think" | "save">("");
  const [listening, setListening] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false); // spoken replies are off until the person turns them on
  const [hasMic, setHasMic] = useState(false);
  const [done, setDone] = useState(false);
  // Voice assist: a hands-free talk — it listens, answers aloud, listens again, until it is sent.
  const [assist, setAssist] = useState<AssistState>("");
  const [liveText, setLiveText] = useState("");
  const assistRef = useRef(false);
  const looping = useRef(false);
  const confirmNow = useRef(false);
  const cutIn = useRef(false); // the orb was tapped while it spoke: stop and listen
  const toSpeak = useRef<string[]>([]);
  const doneRef = useRef(false);
  const saveKey = useRef(""); // the same until this chat is saved: Confirm pressed twice saves once
  const rec = useRef<Recognition | null>(null);
  const heard = useRef("");
  const end = useRef<HTMLDivElement>(null);
  const voiceRef = useRef(voiceOn);
  voiceRef.current = voiceOn;
  // The microphone answers after a render or two: read the latest chat and draft, not the ones from when it started.
  const msgsRef = useRef(msgs);
  msgsRef.current = msgs;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    setHasMic(!!recognitionClass());
    setVoiceOn(localStorage.getItem("mr-voice") === "on");
    // Some phones load their voices late; asking once wakes them up.
    if (canSpeak()) window.speechSynthesis.getVoices();
    return () => { assistRef.current = false; rec.current?.abort(); hush(); };
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, busy, rows]);

  const say = (m: Msg) => {
    setMsgs((x) => [...x, m]);
    if (assistRef.current) toSpeak.current.push(m.text);
    else if (voiceRef.current) speak(m.text);
  };

  async function send(raw: string) {
    const t = raw.trim();
    if (!t || busy) return;
    if (!assistRef.current) hush();
    setText("");
    setQuick([]);
    const next: Msg[] = [...msgsRef.current, { role: "user", text: t }];
    setMsgs(next);
    setBusy("think");
    let autoSend: unknown = null;
    try {
      const res = await fetch("/api/assistant", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: props.mode, draft: draftRef.current, messages: next.filter((m) => !m.tone).map(({ role, text }) => ({ role, text })) }),
      });
      const out = await res.json().catch(() => ({ ok: false, message: "The chat helper did not answer. Try again." }));
      if (!out.ok) { say({ role: "assistant", text: out.message, tone: "err" }); return; }
      setDraft(out.draft); draftRef.current = out.draft;
      setRows(out.rows || []); setMissing(out.missing || []); setCanConfirm(!!out.ready); setQuick(Array.isArray(out.quick) ? out.quick : []);
      say({ role: "assistant", text: out.reply });
      // "yes" at the last step: save it, as if Confirm was pressed.
      if (out.ready && out.draft?.ask === "send") autoSend = out.draft;
    } catch {
      say({ role: "assistant", text: "No connection. Check the internet and try again.", tone: "err" });
    } finally {
      setBusy("");
    }
    if (autoSend) await confirm(autoSend, true);
  }

  async function confirm(d: unknown = draft, now = false) {
    if (!now && (!canConfirm || busy)) return;
    if (!now && !assistRef.current) hush();
    setBusy("save");
    try {
      const out = await chatConfirmAction(props.mode, d, (saveKey.current ||= newKey()));
      if (out.ok) {
        setDone(true); doneRef.current = true; setCanConfirm(false);
        say({ role: "assistant", text: `Done. ${out.message}`, tone: "done", href: out.href, form: out.form });
      } else {
        if (out.unsure) saveKey.current = ""; // they were told to look first: the next Confirm is a new save
        say({ role: "assistant", text: out.unsure ? `${out.message} If it is not there, press Confirm again.` : out.message, tone: "err", href: out.href });
      }
    } catch {
      say({ role: "assistant", text: "No answer came back, so it may be saved already. Check the internet and press Confirm again: it will not be saved twice.", tone: "err" });
    } finally {
      setBusy("");
    }
  }

  function restart() {
    stopAssist();
    saveKey.current = "";
    setMsgs([{ role: "assistant", text: props.intro }]);
    setDraft(null); draftRef.current = null; setRows([]); setMissing([]); setCanConfirm(false); setDone(false); doneRef.current = false; setText(""); setQuick([]);
  }

  function toggleMic() {
    if (listening) { rec.current?.stop(); return; }
    const C = recognitionClass();
    if (!C || busy) return;
    hush();
    const r = new C();
    r.lang = voiceLang(); r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    heard.current = "";
    r.onresult = (e: any) => {
      let all = "";
      for (let i = 0; i < e.results.length; i++) all += e.results[i][0].transcript;
      heard.current = all;
      setText(all);
    };
    r.onerror = (e: any) => {
      if (e?.error === "not-allowed" || e?.error === "service-not-allowed") say({ role: "assistant", text: "The microphone is blocked. Allow the microphone for this app in the phone's settings, or type instead.", tone: "err" });
      else if (e?.error === "no-speech") setText("");
    };
    r.onend = () => {
      setListening(false);
      rec.current = null;
      const t = heard.current.trim();
      if (t) void send(t);
    };
    rec.current = r;
    setListening(true);
    try { r.start(); } catch { setListening(false); }
  }

  /** One turn of listening: what was said, "" for silence, BLOCKED when the microphone cannot be used. */
  function listenOnce(): Promise<string> {
    return new Promise((resolve) => {
      const C = recognitionClass();
      if (!C) { resolve(BLOCKED); return; }
      const r = new C();
      r.lang = voiceLang(); r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
      let said = "", blocked = false;
      r.onresult = (e: any) => {
        let all = "";
        for (let i = 0; i < e.results.length; i++) all += e.results[i][0].transcript;
        said = all;
        setLiveText(all);
      };
      r.onerror = (e: any) => { if (e?.error === "not-allowed" || e?.error === "service-not-allowed") blocked = true; };
      r.onend = () => { rec.current = null; setListening(false); resolve(blocked ? BLOCKED : said.trim()); };
      rec.current = r;
      setListening(true);
      try { r.start(); } catch { rec.current = null; setListening(false); resolve(""); }
    });
  }

  const still = () => assistRef.current && !cutIn.current;
  async function talk(t: string) { setAssist("speak"); await speakAndWait(t, still); }

  /** Listen → answer aloud → listen again, until it is sent, the person says stop, or it goes quiet twice. */
  async function loop() {
    if (looping.current) return;
    looping.current = true;
    try {
      let quiet = 0;
      while (assistRef.current && !doneRef.current) {
        cutIn.current = false;
        setAssist("listen"); setLiveText("");
        const said = confirmNow.current ? "" : await listenOnce();
        if (!assistRef.current) break;
        if (confirmNow.current) {
          // Confirm was tapped on the voice screen while it listened.
          confirmNow.current = false;
          setAssist("think");
          toSpeak.current = [];
          await confirm(draftRef.current, true);
          for (const s of toSpeak.current) await talk(s);
          toSpeak.current = [];
          if (doneRef.current) { stopAssist(); break; }
          continue;
        }
        if (said === BLOCKED) {
          stopAssist();
          say({ role: "assistant", text: "The microphone is blocked. Allow the microphone for this app in the phone's settings, or type instead.", tone: "err" });
          break;
        }
        setLiveText("");
        if (!said) {
          quiet += 1;
          if (quiet >= 2) { setAssist("paused"); break; }
          await talk("I did not hear anything. Please say it again.");
          continue;
        }
        quiet = 0;
        if (STOP_WORDS.test(said)) { await talk("OK. Voice assist is off."); stopAssist(); break; }
        setAssist("think");
        toSpeak.current = [];
        await send(said);
        if (!assistRef.current) break;
        for (const s of toSpeak.current) await talk(s);
        toSpeak.current = [];
        if (doneRef.current) { stopAssist(); break; }
      }
    } finally {
      looping.current = false;
    }
  }

  function startAssist() {
    if (!recognitionClass()) {
      say({ role: "assistant", text: "Voice assist needs the phone's voice typing: use Chrome on Android, or Safari on iPhone. You can still type here.", tone: "err" });
      return;
    }
    if (done) restart();
    hush();
    assistRef.current = true;
    toSpeak.current = [];
    // The first words are spoken straight from the tap, which phones need before they allow speech.
    const opening = msgsRef.current.length > 1 ? "I am listening. Go ahead." : OPENING[props.mode];
    void talk(opening).then(() => loop());
  }
  function assistConfirm() {
    confirmNow.current = true;
    if (assist === "listen") rec.current?.abort();
    else if (assist === "speak") interrupt();
    else if (assist === "paused") void loop();
  }
  /** Tapping the orb: stop talking and listen; while listening, "I have finished"; when paused, start again. */
  function interrupt() { cutIn.current = true; hush(); }
  function orbTap() {
    if (assist === "speak") interrupt();
    else if (assist === "listen") rec.current?.stop();
    else if (assist === "paused") void loop();
  }
  function stopAssist() {
    assistRef.current = false;
    confirmNow.current = false;
    cutIn.current = false;
    setAssist(""); setLiveText("");
    rec.current?.abort(); rec.current = null; setListening(false);
    hush();
  }

  const toggleVoice = () => {
    const v = !voiceOn;
    setVoiceOn(v);
    localStorage.setItem("mr-voice", v ? "on" : "off");
    if (!v) hush();
  };

  if (!props.ready) {
    return (
      <div className="card space-y-3">
        <p className="text-sm text-slate-700"><b>Chat is switched off on this server.</b> Use the normal form.</p>
        <Link href={props.manualHref} className="btn btn-primary">{props.manualLabel}</Link>
      </div>
    );
  }

  let lastBot = -1;
  msgs.forEach((m, i) => { if (m.role === "assistant") lastBot = i; });
  const status = assist === "listen" ? "Listening… speak now" : assist === "think" ? "Thinking…" : assist === "speak" ? "Speaking…" : "Tap the circle to talk";

  return (
    <div className="flex min-h-[calc(100dvh-12rem)] flex-col gap-3">
      <div className="flex items-center gap-2">
        <Link href={props.manualHref} className="mr-auto inline-flex min-h-11 items-center rounded-full px-1 text-sm font-medium text-indigo-700 underline-offset-2 hover:underline">{props.manualLabel}</Link>
        {hasMic && !done && !assist && msgs.length > 1 && (
          <button type="button" onClick={startAssist} className="grid size-11 place-items-center rounded-full bg-indigo-600 text-white shadow-sm hover:bg-indigo-700" aria-label="Talk (voice assist)" title="Talk">
            <AudioLines className="size-5" aria-hidden />
          </button>
        )}
        <button type="button" onClick={toggleVoice} aria-pressed={voiceOn}
          className={`grid size-11 place-items-center rounded-full ring-1 ${voiceOn ? "bg-indigo-50 text-indigo-700 ring-indigo-200" : "bg-white text-slate-600 ring-slate-900/15"}`}
          aria-label={voiceOn ? "Sound on: tap to mute" : "Sound off: tap to hear replies"} title={voiceOn ? "Sound on" : "Sound off"}>
          {voiceOn ? <Volume2 className="size-5" aria-hidden /> : <VolumeX className="size-5" aria-hidden />}
        </button>
        <button type="button" onClick={restart} className="grid size-11 place-items-center rounded-full bg-white text-slate-600 ring-1 ring-slate-900/15" aria-label="Start again" title="Start again">
          <RotateCcw className="size-5" aria-hidden />
        </button>
      </div>

      {hasMic && msgs.length === 1 && !busy && !assist && (
        <button type="button" onClick={startAssist}
          className="flex w-full flex-col items-center gap-2 rounded-3xl bg-gradient-to-br from-indigo-600 to-violet-600 px-4 py-6 text-center text-white shadow-md transition hover:from-indigo-700 hover:to-violet-700">
          <span className="grid size-20 place-items-center rounded-full bg-white/15 ring-2 ring-white/40"><Mic className="size-10" aria-hidden /></span>
          <span className="text-xl font-semibold">Tap to talk</span>
          <span className="text-sm text-indigo-100">Say what you need. Say “yes” to send.</span>
        </button>
      )}

      <div className="flex-1 space-y-3" aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className={`${m.form ? "w-full" : "max-w-[85%]"} rounded-2xl px-4 py-3 text-[15px] leading-relaxed shadow-xs ${
              m.role === "user" ? "rounded-br-md bg-indigo-600 text-white"
                : m.tone === "err" ? "rounded-bl-md bg-rose-50 text-rose-900 ring-1 ring-rose-200"
                : m.tone === "done" ? "rounded-bl-md bg-emerald-50 text-emerald-950 ring-1 ring-emerald-200"
                : "rounded-bl-md bg-white text-slate-800 ring-1 ring-slate-900/10"}`}>
              {m.tone === "done" && <CheckCircle2 className="mb-1 size-5 text-emerald-600" aria-hidden />}
              <p className="whitespace-pre-line">{m.text}</p>
              {m.role === "assistant" && (m.href || (i === lastBot && i > 0)) && (
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  {i === lastBot && i > 0 && (
                    <button type="button" onClick={() => speak(m.text)} className="grid size-9 place-items-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200" aria-label="Read this aloud" title="Read aloud">
                      <Volume2 className="size-4" aria-hidden />
                    </button>
                  )}
                  {m.href && <Link href={m.href} className="btn btn-sm">Open it</Link>}
                </div>
              )}
              {m.form && <div className="mt-3"><FormPreview src={m.form} /></div>}
            </div>
          </div>
        ))}
        {assist === "listen" && liveText && (
          <div className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl rounded-br-md bg-indigo-100 px-4 py-3 text-[15px] italic leading-relaxed text-indigo-900">{liveText}…</div>
          </div>
        )}
        {busy === "think" && (
          <div className="flex justify-start" role="status">
            <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md bg-white px-4 py-3 text-sm text-slate-500 ring-1 ring-slate-900/10">
              <LoaderCircle className="size-4 animate-spin" aria-hidden />Thinking…
            </div>
          </div>
        )}
        {quick.length > 0 && !busy && !done && (
          <div className="flex flex-wrap gap-2" aria-label="Tap an answer">
            {quick.map((q) => (
              <button key={q.label} type="button" onClick={() => send(q.say)}
                className={`min-h-11 rounded-full px-4 py-2 text-left text-[15px] font-medium shadow-xs ring-1 ${"bg-white text-indigo-700 ring-indigo-200 hover:bg-indigo-50"}`}>
                {q.label}
              </button>
            ))}
          </div>
        )}
        {msgs.length === 1 && !busy && (
          <div className="space-y-2" aria-label="Examples">
            <p className="text-xs font-medium text-slate-500">Or tap an example:</p>
            {props.examples.slice(0, 2).map((e) => (
              <button key={e} type="button" onClick={() => send(e)} className="block w-full rounded-2xl bg-white px-4 py-3 text-left text-sm text-slate-700 ring-1 ring-slate-900/10 hover:bg-indigo-50">{e}</button>
            ))}
          </div>
        )}
      </div>

      {canConfirm && !done && (
        <section className="card space-y-3 ring-2 ring-indigo-100" aria-label="What will be saved">
          <h2 className="text-sm font-semibold text-slate-900">What will be saved</h2>
          <dl className="space-y-1 text-sm">
            {rows.map((r, i) => (
              <div key={i} className="flex gap-2"><dt className="w-28 shrink-0 text-slate-500">{r.label}</dt><dd className="font-medium text-slate-900">{r.value}</dd></div>
            ))}
          </dl>
          {missing.length > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200"><b>Still needed:</b> {missing.join("; ")}.</p>}
          <button type="button" onClick={() => (assist ? assistConfirm() : void confirm())} disabled={!canConfirm || !!busy} className="btn btn-primary h-12 w-full text-base disabled:opacity-50">
            {busy === "save" ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <CheckCircle2 className="size-5" aria-hidden />}{props.confirmLabel}
          </button>
        </section>
      )}
      <div ref={end} className="scroll-mb-28" />

      {assist ? (
        <div className="sticky bottom-0 -mx-1 bg-slate-50/95 px-1 pb-2 pt-2 backdrop-blur max-md:bottom-16">
          <div className="flex items-center gap-4 rounded-3xl bg-white p-3 pr-4 shadow-md ring-1 ring-slate-900/10">
            <button type="button" onClick={orbTap} data-state={assist} disabled={assist === "think"}
              aria-label={assist === "speak" ? "Interrupt and talk" : assist === "listen" ? "I have finished talking" : assist === "paused" ? "Tap to talk" : status}
              className="orb size-20 shrink-0 disabled:cursor-wait">
              <span className="orb-wave one" aria-hidden /><span className="orb-wave two" aria-hidden />
            </button>
            <div className="min-w-0 flex-1" role="status" aria-live="polite">
              <p className="font-semibold text-slate-900">{status}</p>
              <p className="text-sm text-slate-500">{assist === "speak" ? "Tap the circle to interrupt" : assist === "listen" ? "Tap the circle when you finish" : assist === "paused" ? "I did not hear anything" : "One moment"}</p>
            </div>
            <button type="button" onClick={stopAssist} className="grid size-11 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200" aria-label="End voice assist">
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <p className="mt-1.5 text-center text-xs text-slate-400">Say “yes” to send when it reads your request back. Say “stop” to end.</p>
        </div>
      ) : done ? (
        <button type="button" onClick={restart} className="btn btn-primary h-12 w-full text-base"><RotateCcw className="size-5" aria-hidden />Start a new one</button>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void send(text); }} className="sticky bottom-0 -mx-1 flex items-end gap-2 bg-slate-50/95 px-1 pb-2 pt-2 backdrop-blur max-md:bottom-16">
          {hasMic && (
            <button type="button" onClick={toggleMic} disabled={!!busy}
              className={`grid size-14 shrink-0 place-items-center rounded-full text-white shadow-md transition disabled:opacity-50 ${listening ? "animate-pulse bg-rose-600" : "bg-indigo-600 hover:bg-indigo-700"}`}
              aria-label={listening ? "Stop listening" : "Speak"} aria-pressed={listening}>
              {listening ? <Square className="size-6" aria-hidden /> : <Mic className="size-7" aria-hidden />}
            </button>
          )}
          <label htmlFor="chat-text" className="sr-only">Type a message</label>
          <textarea id="chat-text" rows={1} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(text); } }}
            placeholder={listening ? "Listening…" : "Type here…"}
            className="input min-h-14 flex-1 resize-none rounded-2xl py-3.5 text-base" disabled={busy === "save"} />
          <button type="submit" disabled={!text.trim() || !!busy} className="grid size-14 shrink-0 place-items-center rounded-full bg-slate-900 text-white disabled:opacity-40" aria-label="Send">
            <SendHorizontal className="size-6" aria-hidden />
          </button>
        </form>
      )}

    </div>
  );
}
