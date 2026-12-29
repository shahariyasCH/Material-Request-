// The floors of a site by name: the usual six, and which floor a written place means. No database here.
export type FloorName = { id: number; name: string };

/** Lowest first. The JVC school is a basement, ground, three floors and the roof. */
export const USUAL_FLOORS = ["Basement", "Ground floor", "1st floor", "2nd floor", "3rd floor", "Roof top"];
const NTH: Record<string, string> = { first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6" };

/** The floors a text speaks of: B, G, R or a number. */
function keys(text: string): Set<string> {
  const t = text.toLowerCase().replace(/[^\p{L}\p{N}/]+/gu, " ").trim();
  const out = new Set<string>();
  if (/\b(basement|basment|bsmt)\b/.test(t)) out.add("B");
  if (/\b(ground (floor|flr|fl|level)|gf|g\/f|g floor)\b/.test(t) || t === "ground") out.add("G");
  if (/\b(roof|rooftop)\b/.test(t)) out.add("R");
  for (const m of t.matchAll(/\b(\d{1,2}) ?(?:st|nd|rd|th)? (?:floor|flr|fl|level)\b/g)) out.add(String(Number(m[1])));
  for (const m of t.matchAll(/\b(?:floor|flr|fl|level|lvl) ?(\d{1,2})\b/g)) out.add(String(Number(m[1])));
  for (const m of t.matchAll(/\b(first|second|third|fourth|fifth|sixth) (?:floor|flr|fl|level)\b/g)) out.add(NTH[m[1]]);
  // "1st and 2nd floor": both, though only the last one says floor.
  for (const m of t.matchAll(/\b(\d{1,2})(?:st|nd|rd|th) (?=(?:and |or |to )?\d{1,2}(?:st|nd|rd|th)\b)/g)) out.add(String(Number(m[1])));
  return out;
}

/** The one floor a written place is on ("Block A, 2nd floor", "GF store room"); null when it says none, or more than one. */
export function floorIn<T extends FloorName>(text: string | null | undefined, floors: T[]): T | null {
  const t = String(text ?? "").trim();
  if (!t) return null;
  const said = keys(t);
  if (said.size > 1) return null;
  const words = ` ${t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const hit = floors.filter((f) => {
    const own = keys(f.name);
    if (own.size === 1) return said.has([...own][0]);
    return !own.size && words.includes(` ${f.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `);
  });
  return hit.length === 1 ? hit[0] : null;
}

/** What is written as the place: the floor, then the room or area ("2nd floor · Room 5"). */
export function placeText(floor: FloorName | null, area: string, floors: FloorName[]): string {
  if (!floor) return area;
  const a = area.trim();
  if (!a || a.toLowerCase() === floor.name.toLowerCase()) return floor.name;
  if (a.toLowerCase().startsWith(`${floor.name.toLowerCase()} ·`) || floorIn(a, floors)?.id === floor.id) return a;
  return `${floor.name} · ${a}`;
}
