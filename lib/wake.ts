// The words that wake the AI agent: "Madar Alwadi", "Hello Madar Alwadi", "Hi Madar Alwadi". The phone's voice typing
// writes a name it does not know in many ways ("madar al wadi", "mother alwadi", "Madara Wadi"), so near spellings count.
const NAMES = ["madaralwadi", "madharalwadi", "madharalwadhi", "madhralwadhi", "madarawadi"];
const MAX_OFF = 3;

/** How many letters differ (Levenshtein). */
function off(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** null when the name was not said; otherwise what was said after it ("" when only the name was said). */
export function heardName(text: string): string | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  let best: { off: number; end: number } | null = null;
  for (let i = 0; i < words.length; i++) {
    let joined = "";
    for (let n = 1; n <= 4 && i + n <= words.length; n++) {
      joined += words[i + n - 1].toLowerCase().replace(/[^a-z]/g, "");
      if (joined.length < 8 || joined.length > 16 || joined[0] !== "m") continue;
      const d = Math.min(...NAMES.map((x) => off(joined, x)));
      if (d <= MAX_OFF && (!best || d < best.off)) best = { off: d, end: i + n };
    }
  }
  if (!best) return null;
  return words.slice(best.end).join(" ").replace(/^[\s,.!?-]+/, "").trim();
}
