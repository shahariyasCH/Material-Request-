// The browser's own voice typing and speaking, shared by the chat helpers and the AI agent.
// Voice typing: Chrome on Android and computers, Safari on iPhone 14.5+. Not in Firefox.
export type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null;
};
export const recognitionClass = (): (new () => Recognition) | null =>
  typeof window === "undefined" ? null : ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null);
export const voiceLang = () => (typeof navigator !== "undefined" && /^en-/i.test(navigator.language) ? navigator.language : "en-US");
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

export function utterance(text: string) {
  const u = new SpeechSynthesisUtterance(text);
  const lang = voiceLang();
  const voices = window.speechSynthesis.getVoices();
  u.voice = voices.find((v) => v.lang === lang) || voices.find((v) => /^en/i.test(v.lang)) || null;
  u.lang = u.voice?.lang || lang;
  u.rate = 0.95;
  return u;
}
export const hush = () => { if (canSpeak()) window.speechSynthesis.cancel(); };

/** Speaks and resolves when it has finished (or after a safe time, as some phones never say they finished). */
export function sayAndWait(text: string): Promise<void> {
  if (!canSpeak() || !text) return Promise.resolve();
  return new Promise((done) => {
    let over = false;
    const finish = () => { if (!over) { over = true; clearTimeout(t); done(); } };
    const u = utterance(text);
    u.onend = finish; u.onerror = finish;
    const t = setTimeout(finish, 2500 + text.length * 90);
    window.speechSynthesis.speak(u);
  });
}

/** Only one thing can use the microphone: tells the agent's wake-word listener to let go of it, or that it is free again. */
export const MIC_EVENT = "mr-mic";
export const micInUse = (on: boolean) => window.dispatchEvent(new CustomEvent(MIC_EVENT, { detail: on }));
