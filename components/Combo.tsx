"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

export type ComboOption = { value: string; note?: string };
const MAX = 100;

/**
 * A text box with a list to pick from; anything else may still be typed.
 * Used instead of <datalist>, which many phone browsers show badly or not at all.
 * Give `value` + `onChange` to control it, or `name` + `defaultValue` inside a plain form.
 * The list pushes the page down on phones (nothing can cut it off) and floats on larger screens,
 * except with `inline`, for boxes inside a scrolling table.
 */
export default function Combo(props: {
  id?: string; name?: string; options: (string | ComboOption)[]; value?: string; defaultValue?: string; onChange?: (v: string) => void;
  placeholder?: string; required?: boolean; inline?: boolean; "aria-label"?: string;
}) {
  const auto = useId();
  const id = props.id || auto;
  const listId = `${id}-list`;
  const [own, setOwn] = useState(props.defaultValue || "");
  const value = props.value ?? own;
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false); // false: just opened, so show everything, not only what matches the box
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const options = props.options.map((o) => (typeof o === "string" ? { value: o } as ComboOption : o));
  const q = value.trim().toLowerCase();
  const words = typed && q ? q.split(/\s+/) : [];
  const hits = options.filter((o) => words.every((w) => o.value.toLowerCase().includes(w)));
  const done = typed && hits.length === 1 && hits[0].value.toLowerCase() === q;
  const showing = open && hits.length > 0 && !done;

  const set = (v: string) => { setOwn(v); props.onChange?.(v); };
  const show = () => { setTyped(false); setActive(-1); setOpen(true); };
  const choose = (v: string) => { set(v); setOpen(false); if (matchMedia("(pointer: coarse)").matches) input.current?.blur(); };

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => !box.current?.contains(e.target as Node);
    // Closing on the finished click, not on the press: the list moves the page, and the tap must still land.
    const click = (e: Event) => { if (outside(e)) setOpen(false); };
    const focus = (e: Event) => { if (outside(e) && (e.target as Element).matches("input, select, textarea")) setOpen(false); };
    document.addEventListener("click", click);
    document.addEventListener("focusin", focus);
    // On a phone the keyboard covers half the screen: bring the box to the top so the list is in view.
    const t = matchMedia("(pointer: coarse)").matches ? setTimeout(() => box.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 300) : undefined;
    return () => { document.removeEventListener("click", click); document.removeEventListener("focusin", focus); clearTimeout(t); };
  }, [open]);
  useEffect(() => { if (active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, listId]);

  const onKey = (e: React.KeyboardEvent) => {
    const last = Math.min(hits.length, MAX) - 1;
    if (e.key === "ArrowDown") { e.preventDefault(); if (showing) setActive((a) => Math.min(a + 1, last)); else show(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && showing) { e.preventDefault(); if (active >= 0) choose(hits[active].value); else setOpen(false); }
    else if (e.key === "Escape" || e.key === "Tab") setOpen(false);
  };

  return (
    <div ref={box} className="relative scroll-mt-8">
      <div className="relative">
        <input ref={input} id={id} name={props.name} type="text" role="combobox" aria-expanded={showing} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={showing && active >= 0 ? `${listId}-${active}` : undefined} aria-label={props["aria-label"]}
          autoComplete="off" autoCorrect="off" spellCheck={false} required={props.required} placeholder={props.placeholder}
          className={`input ${options.length ? "pr-11" : ""}`} value={value}
          onChange={(e) => { set(e.target.value); setTyped(true); setActive(-1); setOpen(document.activeElement === input.current); }}
          onFocus={show} onClick={() => { if (!open) show(); }} onKeyDown={onKey} />
        {options.length > 0 && (
          <button type="button" tabIndex={-1} aria-label={showing ? "Hide the list" : "Show the list"}
            className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-lg text-slate-500"
            onMouseDown={(e) => e.preventDefault()} onClick={() => (showing ? setOpen(false) : show())}>
            <ChevronDown className={`size-4 transition-transform ${showing ? "rotate-180" : ""}`} aria-hidden />
          </button>
        )}
      </div>
      {showing && (
        <ul id={listId} role="listbox" aria-label="Choices"
          className={`mt-1 max-h-60 w-full overflow-y-auto overscroll-contain rounded-lg bg-white py-1 shadow-pop ring-1 ring-slate-900/10 ${props.inline ? "" : "md:absolute md:z-30"}`}>
          {hits.slice(0, MAX).map((o, i) => (
            <li key={`${o.value}-${i}`} id={`${listId}-${i}`} role="option" aria-selected={o.value.toLowerCase() === q}
              onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o.value)}
              className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-slate-50 active:bg-indigo-50 md:min-h-9 ${i === active ? "bg-indigo-50" : ""} ${o.value.toLowerCase() === q ? "font-semibold text-indigo-700" : "text-slate-800"}`}>
              <span className="min-w-0 break-words">{o.value}</span>
              {o.note && <span className="shrink-0 text-xs font-normal text-slate-500">{o.note}</span>}
            </li>
          ))}
          {hits.length > MAX && <li role="presentation" className="px-3 py-2 text-xs text-slate-500">{hits.length - MAX} more. Type a few letters to find them.</li>}
        </ul>
      )}
    </div>
  );
}
