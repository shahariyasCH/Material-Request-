// Optional: Google Gemini reads what the person said and rewrites it as short, plain English for the
// built-in chat helper (lib/chat-engine.ts), which still asks the questions and builds the request.
// Switched on only when the server has GEMINI_API_KEY. Without it, or when Gemini is slow or fails,
// the person's own words go to the built-in helper unchanged, so the chat always works.
// What goes to Google: the message, the chat's last question, and the names of items, sites, stores
// and LPOs the person can use. Nothing is saved by Gemini; Confirm saves with the normal rules.

export const geminiOn = () => !!process.env.GEMINI_API_KEY && process.env.MR_GEMINI !== "0";
const MODEL = () => process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
const TIMEOUT_MS = 8000;

const RULES = `You rewrite a chat message from a construction store keeper in Dubai into short, plain English for a simple computer parser.
Rules:
- Keep every number, item, quantity, unit, site, store, LPO, date and time the person said. Never add anything they did not say, and never guess a quantity.
- Translate any language (Hindi, Urdu, Malayalam, Tamil, Arabic, Tagalog, Bengali, mixed English) into English.
- Fix spelling and voice-typing mistakes. When the person clearly means a name from the lists, use that exact name.
- Write each item as "<number> <unit> <item name>", separated by commas, for example "20 bags Cement, 5 pieces Safety helmet".
- Write days and times like "tomorrow 8 am", "today 2 pm", "30 December", "time 10 am".
- To remove an item write "remove <item name>" or "remove <number in the list>". To change a quantity write "make <item name> <number>".
- A yes answer is just "yes"; a no answer (no more items, nothing else) is just "no".
- If the message only answers the last question (a number, a site, a day), write only that answer.
- Words like "note", "please", "sir", "bhai", "ok so" add nothing: leave them out.
- If you cannot understand it, return it unchanged.
Reply with the rewritten message only: one line, no quotes, no explanation.`;

/** The plain forms each chat understands best, added to the rules for that chat. */
const MODE_RULES: Record<string, string> = {
  request: `This chat raises a material request. Items: "<number> <unit> <item name>". Site: "for <site name>". Needed by: "tomorrow 8 am". Remove: "remove <item>". Change a quantity: "make <item> <number>".`,
  receive: `This chat records goods that arrived on an LPO. LPO: its number, for example "LPO-2026-0006". Good quantities: "<number> <unit> <item>". Turned away: "<number> <unit> <item> rejected <reason>", for example "2 bags Cement rejected wet". Everything arrived: "everything came". Where the goods were put (or a correction of it): "placed at <place>", keeping the place words exactly as said, for example "placed at JVC store". Delivery note: "delivery note <number>". Expiry: "expiry March 2027".`,
  stock: `This chat answers stock questions and records stock changes. Question: "how much <item>". A count: "I counted <number> <unit> <item> at <store>". Taking off: "remove <number> <unit> <item> used on site" (or damaged, lost, expired). Adding: "add <number> <unit> <item> found".`,
  lpo: `This chat drafts an LPO (purchase order). Request: its number, for example "MRF-JVC-2026-0012". Supplier: "from <supplier name>". Prices: "<item> <price>", for example "cement 18". Remove a line: "remove <line number>". Delivery: "delivery tomorrow".`,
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
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL())}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: ctx.mode && MODE_RULES[ctx.mode] ? `${RULES}\n${MODE_RULES[ctx.mode]}` : RULES }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 1024 },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) { console.warn(`[gemini] HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`); return null; }
    const out: any = await res.json();
    const parts: any[] = out?.candidates?.[0]?.content?.parts || [];
    const said = parts.filter((p) => typeof p?.text === "string" && !p.thought).map((p) => p.text).join(" ")
      .replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").trim();
    return said && said.length <= 600 ? said : null;
  } catch (e) {
    console.warn(`[gemini] ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
