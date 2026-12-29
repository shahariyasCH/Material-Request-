// Optional: Google Gemini reads what the person said and rewrites it as short, plain English for the
// built-in chat helper (lib/chat-engine.ts), which still asks the questions and builds the request.
// Switched on only when the server has GEMINI_API_KEY. Without it, or when Gemini is slow or fails,
// the person's own words go to the built-in helper unchanged, so the chat always works.
// What goes to Google: the message, the chat's last question, and the names of items, sites, stores
// and LPOs the person can use. Nothing is saved by Gemini; Confirm saves with the normal rules.

export const geminiOn = () => !!process.env.GEMINI_API_KEY && process.env.MR_GEMINI !== "0";
const MODEL = () => process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
/** Someone is waiting on a phone: after this the built-in helper answers from the person's own words. */
const TIMEOUT_MS = 4000;

const RULES = `You rewrite a chat message from a construction store keeper in Dubai into short, plain English for a simple computer parser.
Rules:
- Keep every number, item, quantity, unit, site, store, LPO, date and time the person said. Never add anything they did not say, and never guess a quantity.
- Translate any language (Hindi, Urdu, Malayalam, Tamil, Arabic, Tagalog, Bengali, mixed English) into English.
- Fix spelling and voice-typing mistakes. When the person clearly means a name from the lists, use that exact name. Another kind, colour, brand or size is not that item ("white cement" is not "Cement OPC", 12mm is not 8mm): then keep the person's words.
- Write each item as "<number> <unit> <item name>", separated by commas, for example "20 bags Cement, 5 pieces Safety helmet".
- Write days and times like "tomorrow 8 am", "today 2 pm", "30 December", "time 10 am".
- To remove an item write "remove <item name>" or "remove <number in the list>". To change a quantity write "make <item name> <number>".
- Keep the unit the person said. Never convert one unit to another.
- A yes answer is just "yes"; a no answer (no more items, nothing else) is just "no". A yes with a change ("ok but remove cement") is not a yes: write only the change.
- If the message only answers the last question (a number, a site, a day), write only that answer.
- Words like "note", "please", "sir", "bhai", "ok so" add nothing: leave them out.
- If you cannot understand it, return it unchanged.
Reply with the rewritten message only: one line, no quotes, no explanation.`;

/** The plain forms each chat understands best, added to the rules for that chat. */
const MODE_RULES: Record<string, string> = {
  request: `This chat raises a material request. Items: "<number> <unit> <item name>". Site: "for <site name>". Needed by: "tomorrow 8 am". Remove: "remove <item>". Change a quantity: "make <item> <number>".`,
  receive: `This chat records goods that arrived on an LPO. LPO: its number, for example "LPO-2026-0006". Good quantities: "<number> <unit> <item>". Turned away: "<number> <unit> <item> rejected <reason>", for example "2 bags Cement rejected wet". Everything arrived: "everything came". Where the goods were put (or a correction of it): "placed at <place>", keeping the place words exactly as said, for example "placed at JVC store". Delivery note: "delivery note <number>". Expiry: "expiry March 2027".`,
  stock: `This chat answers stock questions and records stock changes. Question: "how much <item>". A count: "I counted <number> <unit> <item> at <store>". Taking off: "remove <number> <unit> <item> used on site" (or damaged, lost, expired). Adding: "add <number> <unit> <item> found".`,
  lpo: `This chat drafts an LPO (purchase order). Request: its number, for example "MRF-JVC-2026-0012". Supplier: "from <supplier name>". Prices: "<item> at <price> dirham", for example "cement at 18 dirham". Remove a line: "remove <line number>". Delivery: "delivery tomorrow".`,
};

/** Short, clear messages go straight to the built-in helper: no need to ask Gemini. */
export function plainEnough(text: string) {
  const t = text.trim().toLowerCase();
  return t.split(/\s+/).length <= 2 && /^[a-z0-9 .:,-]*$/.test(t);
}

export type GeminiContext = { lastQuestion: string | null; names: { label: string; list: string[] }[]; mode?: string; state?: string };

/** The message rewritten by Gemini, or null to use the person's own words. */
export async function geminiRewrite(text: string, ctx: GeminiContext): Promise<string | null> {
  if (!geminiOn() || plainEnough(text)) return null;
  const lists = ctx.names.filter((n) => n.list.length).map((n) => `${n.label}: ${n.list.slice(0, 400).join("; ")}`).join("\n");
  const prompt = `${ctx.state ? `Filled in so far:\n${ctx.state.slice(0, 1500)}\n` : ""}${ctx.lastQuestion ? `Last question from the chat: ${ctx.lastQuestion.replace(/\s+/g, " ").slice(0, 400)}\n` : ""}${lists}\nMessage: ${text.slice(0, 1000)}`;
  // Gives up in time even when the answer has started but never ends.
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => { timer = setTimeout(() => { console.warn("[gemini] no answer in time"); done(null); stop.abort(); }, TIMEOUT_MS); });
  try {
    return await Promise.race([ask(), late]);
  } catch (e) {
    console.warn(`[gemini] ${e instanceof Error ? e.message : e}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
  async function ask(): Promise<string | null> {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: ctx.mode && MODE_RULES[ctx.mode] ? `${RULES}\n${MODE_RULES[ctx.mode]}` : RULES }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 1024 },
      }),
      signal: stop.signal,
    });
    if (!res.ok) { console.warn(`[gemini] HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`); return null; }
    const out: any = await res.json();
    const parts: any[] = out?.candidates?.[0]?.content?.parts || [];
    const said = parts.filter((p) => typeof p?.text === "string" && !p.thought).map((p) => p.text).join(" ")
      .replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").trim();
    return said && said.length <= 600 && sensible(text, said) ? said : null;
  }
}

const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;
/** A strange answer (an explanation, an apology, or the person's numbers gone) is not used. */
function sensible(text: string, said: string): boolean {
  if (/\b(i cannot|i can't|as an ai|i'm sorry|the message|the user|rewritten)\b/i.test(said) && !/\b(sorry|message|user)\b/i.test(text)) return false;
  const nums = (t: string) => (t.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+/g) || []).map(Number).filter((n) => n > 0);
  const mine = nums(text), kept = nums(said);
  // "17:00" may come back as "5 pm" and "15/1/2027" as "15 January 2027"; any other number gone is an item or a quantity lost.
  const has = (n: number) => kept.includes(n) || (n > 12 && n < 24 && kept.includes(n - 12)) || (n <= 12 && MONTH.test(said) && /\d\s*[/-]\s*\d/.test(text));
  const missing = mine.filter((n) => !has(n)).length;
  // "20, no sorry 30": a number the person took back may go.
  return !missing || (missing < mine.length && /\b(no|not|nahi|nahin|sorry|instead|change|wrong|galat|la)\b/i.test(text));
}
