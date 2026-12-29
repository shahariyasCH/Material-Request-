"use client";
// Keeps what was typed when a form comes back with an error. The server answers a refused form by reloading the page with
// ?err=…; without this, every box would be empty again. On submit the form's boxes are saved in this tab's sessionStorage;
// when the page comes back with an error they are put back, and on success (no error) they are dropped.
// Passwords, files and hidden fields are never kept. A form with data-keep="own" keeps its own state (see useKeepForm).
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { formId } from "./form-id";

const PREFIX = "mr-keep:";
const CRASH = "mr-crash";
const MAX_AGE = 60 * 60_000; // the signal can be away for a while
/** The error page was shown while saving on this address (app/error.tsx): what was typed comes back after "Try again". */
export const noteCrash = () => { try { sessionStorage.setItem(CRASH, JSON.stringify({ at: Date.now(), path: location.pathname })); } catch { /* storage off */ } };
function crashed(): boolean {
  try {
    const c = JSON.parse(sessionStorage.getItem(CRASH) || "null");
    return !!c && c.path === location.pathname && Date.now() - c.at < MAX_AGE;
  } catch { return false; }
}
/** Something is being sent again, or the person went elsewhere: the crash is over, a later form must start empty. */
const crashOver = () => { try { sessionStorage.removeItem(CRASH); } catch { /* storage off */ } };
type Saved = { at: number; fields: [string, string | boolean][] };

const skip = (el: Element) => {
  const t = (el as HTMLInputElement).type;
  return !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)
    || ["password", "file", "hidden", "submit", "button", "reset", "image"].includes(t) || (el as HTMLInputElement).disabled;
};
/** A field's key: its name (with its place among same-named fields), else its id. */
function keys(form: HTMLFormElement): [string, Element][] {
  const seen: Record<string, number> = {};
  const out: [string, Element][] = [];
  for (const el of Array.from(form.elements)) {
    if (skip(el)) continue;
    const e = el as HTMLInputElement;
    const base = e.name ? `n:${e.name}${e.type === "checkbox" || e.type === "radio" ? `=${e.value}` : ""}` : e.id ? `i:${e.id}` : "";
    if (!base) continue;
    const n = (seen[base] = (seen[base] ?? -1) + 1);
    out.push([`${base}#${n}`, el]);
  }
  return out;
}
/** Sets a value so React sees it too (controlled inputs listen to input/change events). */
function put(el: Element, v: string | boolean) {
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    if (el.checked !== v) el.click();
    return;
  }
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if ((el as HTMLInputElement).value === v) return;
  setter?.call(el, String(v));
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

const pageKey = (path: string) => `${PREFIX}${path}:`;
const formsOnPage = () => Array.from(document.querySelectorAll<HTMLFormElement>("main form"));

export default function FormKeeper() {
  const path = usePathname();
  const sp = useSearchParams();
  const err = sp.get("err"), n = sp.get("n"); // n changes with every answer: the same error twice counts too

  // Save on submit (capture, so it runs before the page changes).
  useEffect(() => {
    const onSubmit = (e: Event) => {
      crashOver();
      const form = e.target as HTMLFormElement;
      if (!(form instanceof HTMLFormElement) || form.dataset.keep === "off" || form.dataset.keep === "own") return;
      if (!formsOnPage().includes(form)) return;
      const fields = keys(form).map(([k, el]) => [k, el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? el.checked : (el as HTMLInputElement).value] as [string, string | boolean]);
      try { sessionStorage.setItem(pageKey(location.pathname) + formId(form), JSON.stringify({ at: Date.now(), fields } satisfies Saved)); } catch { /* storage full or off */ }
    };
    document.addEventListener("submit", onSubmit, true);
    return () => document.removeEventListener("submit", onSubmit, true);
  }, []);

  // Enter (or "Go" on a phone keyboard) in a one-line box must not send a longer form half-filled. Search boxes and
  // one- or two-box forms still go with Enter.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (e.key !== "Enter" || e.defaultPrevented || !(t instanceof HTMLInputElement) || ["submit", "button", "checkbox", "radio", "file"].includes(t.type)) return;
      const form = t.form;
      if (!form || !/^javascript:/i.test(form.getAttribute("action") || "") && form.method !== "post") return;
      if (Array.from(form.elements).filter((el) => !skip(el) || (el as HTMLInputElement).type === "file").length > 2) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Put back after an error; forget after a success.
  useEffect(() => {
    const back = !!err || crashed();
    if (!crashed()) crashOver(); // it was on another page
    const t = setTimeout(() => {
      const mine = Object.keys(sessionStorage).filter((k) => k.startsWith(pageKey(path)));
      if (!back) { mine.forEach((k) => sessionStorage.removeItem(k)); return; }
      for (const k of mine) {
        // Only into the very same form (the same LPO, the same line), never the one that took its place in the list.
        const same = formsOnPage().filter((f) => formId(f) === k.slice(pageKey(path).length));
        let saved: Saved | null = null;
        try { saved = JSON.parse(sessionStorage.getItem(k) || "null"); } catch { saved = null; }
        sessionStorage.removeItem(k);
        const form = same.length === 1 ? same[0] : null;
        if (!saved || !form || Date.now() - saved.at > MAX_AGE) continue;
        const now = new Map(keys(form));
        // Ticks first: they can switch on boxes that are greyed out until then.
        const ordered = [...saved.fields].sort((a, b) => Number(typeof b[1] === "boolean") - Number(typeof a[1] === "boolean"));
        for (const [key, v] of ordered) { const el = now.get(key); if (el) put(el, v); }
        requestAnimationFrame(() => { for (const [key, v] of saved!.fields) { const el = now.get(key); if (el && typeof v !== "boolean") put(el, v); } });
      }
    }, 60);
    return () => clearTimeout(t);
  }, [path, err, n]);

  return null;
}

/**
 * For a form whose rows live in React state (LPO, request): save that state on submit, and get it back once when the
 * page returns with an error. Plain named boxes in the same form are put back too.
 */
export function useKeepForm<T>(key: string, snapshot: () => T, restore: (t: T) => void) {
  const storeKey = `${PREFIX}own:${key}`;
  const sp = useSearchParams();
  const err = sp.get("err"), n = sp.get("n");
  // Runs when the page opens and again when an error arrives (the form may stay on screen with its plain boxes reset).
  useEffect(() => {
    const raw = sessionStorage.getItem(storeKey);
    sessionStorage.removeItem(storeKey);
    if ((!err && !crashed()) || !raw) return;
    try {
      const saved = JSON.parse(raw) as { at: number; state: T; fields: [string, string][] };
      if (Date.now() - saved.at > MAX_AGE) return;
      restore(saved.state);
      setTimeout(() => {
        const form = document.querySelector<HTMLFormElement>(`form[data-keep-key="${CSS.escape(key)}"]`);
        if (!form) return;
        for (const [name, v] of saved.fields) {
          const el = form.elements.namedItem(name);
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) put(el, v);
        }
      }, 60);
    } catch { /* bad JSON: start empty */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [err, n]);
  /** Pass to the form's onSubmit. */
  return (e: React.FormEvent<HTMLFormElement>) => {
    const fields: [string, string][] = [];
    for (const el of Array.from(e.currentTarget.elements)) {
      const x = el as HTMLInputElement;
      if (!x.name || skip(el) || x.type === "checkbox" || x.type === "radio") continue;
      fields.push([x.name, x.value]);
    }
    try { sessionStorage.setItem(storeKey, JSON.stringify({ at: Date.now(), state: snapshot(), fields })); } catch { /* storage full or off */ }
  };
}
