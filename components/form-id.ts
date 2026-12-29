/**
 * Which form this is: its fixed hidden fields (the LPO, the line, the kind) and the names of its boxes. Not what was typed,
 * not its place on the page and not which lines are open just now: all of those can differ after a reload.
 * React adds its own "$ACTION…" fields only to a page that came from the server, so they are left out too.
 */
const NOT_FIXED = new Set(["once", "lines_json", "signature", "reason", "po_line_ids"]);
export function formId(form: HTMLFormElement): string {
  if (form.dataset.keepKey) return form.dataset.keepKey;
  const fixed = (n: string) => !!n && !n.startsWith("$") && !NOT_FIXED.has(n) && !/_\d+$/.test(n);
  const hidden = Array.from(form.querySelectorAll<HTMLInputElement>("input[type=hidden][name]")).filter((x) => fixed(x.name)).map((x) => `${x.name}=${x.value}`);
  const names = Array.from(form.elements, (x) => (x as HTMLInputElement).name || "").filter(fixed);
  return JSON.stringify([hidden.sort(), [...new Set(names)].sort()]);
}
