// A second unit for an item: bought and kept in one (1 m³), given out in another (15 wheelbarrows).
// Stock is always kept in item.unit; alt_per says how many alt_unit make one of it. Used on the server and in the browser.
import { qtyFmt } from "./shared";

export type Measured = { unit: string; alt_unit?: string | null; alt_per?: number | null };

const round = (n: number) => Math.round(n * 1e6) / 1e6;
export const hasAlt = (i?: Measured | null): boolean => !!i?.alt_unit && Number(i.alt_per) > 0;
export const toAlt = (i: Measured, q: number) => {
  const x = q * Number(i.alt_per), whole = Math.round(x);
  return whole && Math.abs(x - whole) <= 0.005 ? whole : round(x); // 10 wheelbarrows are kept as 0.666667 m³: still 10, not 10.000005
};
export const fromAlt = (i: Measured, q: number) => round(q / Number(i.alt_per));

/** "wheelbarrows" for 2, "wheelbarrow" for 1; short units (pcs, kg, m³) stay as they are. */
export function unitText(unit: string, q: number): string {
  if (Math.abs(q - 1) < 1e-9 || !/^(bag|roll|ton|set|box|pail|bucket|yard|wheelbarrow|drum|sheet|length|pair|lot)$/.test(unit)) return unit;
  return unit === "box" ? "boxes" : `${unit}s`;
}
/** "30 wheelbarrows", or "" for an item with one unit. */
export const altText = (i: Measured, q: number) => (hasAlt(i) ? `${qtyFmt(toAlt(i, q))} ${unitText(i.alt_unit!, toAlt(i, q))}` : "");
/** "2 m³ (30 wheelbarrows)", or "2 m³". */
export const qtyBoth = (i: Measured, q: number) => `${qtyFmt(q)} ${i.unit}${hasAlt(i) ? ` (${altText(i, q)})` : ""}`;
/** "1 m³ = 15 wheelbarrows" */
export const ruleText = (i: Measured) => (hasAlt(i) ? `1 ${i.unit} = ${altText(i, 1)}` : "");
/** Screens show 3 decimals: a typed amount this close to the whole amount means all of it. */
export const SHOWN = 0.0005 + 1e-9;
/** A typed quantity is rounded: when it means "all of it", it is all of it. main: typed in the unit the stock is kept in. */
export const snap = (i: Measured, q: number, all: number, main = false) => {
  const per = Number(i.alt_per);
  const near = main ? SHOWN : hasAlt(i) ? 0.005 / per + 2e-5 : 0;
  return all > 0 && Math.abs(q - all) <= near ? all : q;
};
