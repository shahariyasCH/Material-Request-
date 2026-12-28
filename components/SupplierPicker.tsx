"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Building2, Check, ChevronDown, Phone, Plus, Search, X } from "lucide-react";

export type Sup = { id: number; name: string; phone?: string | null; email?: string | null; contact_person?: string | null };
type Opt = { value: string; sup?: Sup; group: string; isNew?: boolean };
const LIST_MAX = 50; // the list shows this many at once; typing narrows it

/**
 * One search box that opens a list of suppliers; picking one shows it as a card with a "Change" link.
 * Posts the choice as `supplier` (an id, "other:<id>" for another company's supplier, or "new").
 */
export default function SupplierPicker(props: {
  mine: Sup[];
  groups: [string, Sup[]][];
  value: string;
  onChange: (value: string, sup?: Sup, typed?: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const all: Opt[] = useMemo(() => [
    ...props.mine.map((s) => ({ value: String(s.id), sup: s, group: "This company" })),
    ...props.groups.flatMap(([co, l]) => l.map((s) => ({ value: `other:${s.id}`, sup: s, group: `From ${co}` }))),
  ], [props.mine, props.groups]);

  const q = query.trim().toLowerCase();
  const shown: Opt[] = useMemo(() => {
    const hit = all.filter((o) => !q || [o.sup!.name, o.sup!.phone, o.sup!.contact_person].some((f) => f && String(f).toLowerCase().includes(q)));
    const exact = all.some((o) => o.sup!.name.trim().toLowerCase() === q);
    return [...hit.slice(0, LIST_MAX), ...(exact ? [] : [{ value: "new", group: "", isNew: true }])];
  }, [all, q]);
  const hidden = useMemo(() => Math.max(0, all.filter((o) => !q || [o.sup!.name, o.sup!.phone, o.sup!.contact_person].some((f) => f && String(f).toLowerCase().includes(q))).length - LIST_MAX), [all, q]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  useEffect(() => { list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const choose = (o: Opt) => {
    props.onChange(o.value, o.sup, o.isNew ? query.trim() : undefined);
    setOpen(false);
    setQuery("");
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { if (open && shown[active]) { e.preventDefault(); choose(shown[active]); } }
    else if (e.key === "Escape") setOpen(false);
  };

  const picked = all.find((o) => o.value === props.value);
  if (picked || props.value === "new") {
    const s = picked?.sup;
    return (
      <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5" data-testid="supplier-picked">
        <input type="hidden" name="supplier" value={props.value} />
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-white text-indigo-600 ring-1 ring-slate-200"><Building2 size={18} /></span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-slate-900">{s ? s.name : "New supplier"}</div>
          <div className="truncate text-xs text-slate-500">
            {s ? [s.phone, s.contact_person, picked!.group !== "This company" ? `${picked!.group} — copied in when the PO is saved` : null].filter(Boolean).join(" · ") || "No phone saved"
               : "Fill in the details below"}
          </div>
        </div>
        <button type="button" className="btn btn-sm shrink-0" onClick={() => { props.onChange(""); setOpen(true); setTimeout(() => input.current?.focus(), 0); }}>
          Change
        </button>
      </div>
    );
  }

  let lastGroup = "";
  return (
    <div className="relative" ref={box}>
      <input type="hidden" name="supplier" value="" />
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          ref={input}
          id="supsearch"
          role="combobox"
          aria-expanded={open}
          aria-controls="sup-list"
          aria-label="Supplier"
          autoComplete="off"
          className="input pl-9 pr-9"
          placeholder="Search by name, phone or contact…"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKey}
          // keeps the browser's "please fill in" check: nothing picked = empty and required
          required
        />
        {query ? (
          <button type="button" aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700" onClick={() => { setQuery(""); input.current?.focus(); }}><X size={16} /></button>
        ) : (
          <ChevronDown size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
        )}
      </div>
      {open && (
        <ul id="sup-list" ref={list} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          {shown.map((o, i) => {
            const head = !o.isNew && o.group !== lastGroup ? (lastGroup = o.group) : null;
            return (
              <li key={o.value} role="presentation">
                {head && <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{head}{head !== "This company" ? " · copied in when picked" : ""}</div>}
                {o.isNew && shown.length > 1 && <div className="my-1 border-t border-slate-100" />}
                <div
                  role="option"
                  aria-selected={i === active}
                  data-i={i}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => { e.preventDefault(); choose(o); }}
                  className={`flex cursor-pointer items-center gap-3 px-3 py-2.5 ${i === active ? "bg-indigo-50" : ""}`}
                >
                  {o.isNew ? (
                    <>
                      <span className="grid size-7 place-items-center rounded-md bg-indigo-600 text-white"><Plus size={15} /></span>
                      <span className="text-sm font-medium text-indigo-700">{query.trim() ? `Add “${query.trim()}” as a new supplier` : "Add a new supplier"}</span>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-900">{o.sup!.name}</span>
                        {(o.sup!.phone || o.sup!.contact_person) && (
                          <span className="flex items-center gap-1 truncate text-xs text-slate-500">
                            {o.sup!.phone && <><Phone size={11} />{o.sup!.phone}</>}
                            {o.sup!.phone && o.sup!.contact_person && " · "}
                            {o.sup!.contact_person}
                          </span>
                        )}
                      </span>
                      {i === active && <Check size={15} className="text-indigo-600" />}
                    </>
                  )}
                </div>
              </li>
            );
          })}
          {hidden > 0 && <li className="border-t border-slate-100 px-3 py-2 text-xs text-slate-500">{hidden} more: type part of the name or phone to find them.</li>}
          {shown.length === 1 && q && <li className="px-3 pb-2 text-xs text-slate-500">No supplier matches “{query.trim()}”.</li>}
        </ul>
      )}
    </div>
  );
}
