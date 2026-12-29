"use client";

import { Building2, HardHat, IdCard, Upload } from "lucide-react";
import Combo from "@/components/Combo";
import PhotoInput from "@/components/PhotoInput";
import FloorPick, { type FloorOption } from "@/components/FloorPick";

export type Person = { id: number; kind: "employee" | "outside"; name: string; emp_no: string | null; eid_no: string | null; phone: string | null; company_name: string | null; has_eid: number };
export type ToKind = "site" | "employee" | "outside";

const KINDS = [
  { v: "site", label: "Site", note: "An area or floor", icon: Building2 },
  { v: "employee", label: "Employee", note: "Name or ID", icon: HardHat },
  { v: "outside", label: "Outside person", note: "Emirates ID", icon: IdCard },
] as const;
const DAYS: Record<number, string> = { 0: "Today", 1: "Tomorrow", 3: "3 days", 7: "1 week", 30: "1 month" };

/** The return date a new issue starts with: an outside person brings a tool back the same day, everyone else in a week. */
export const usualDue = (kind: ToKind, days: { d: number; date: string }[]) => days.find((x) => x.d === (kind === "outside" ? 0 : 7))?.date ?? "";

/** Who takes the things: a site area, an employee, or an outside person with their Emirates ID. */
export function WhoFields({ kind, setKind, personId, setPersonId, people, zones, floors = [], floor = "", setFloor }: { kind: ToKind; setKind: (k: ToKind) => void; personId: string; setPersonId: (id: string) => void; people: Person[]; zones: string[]; /** The floors of the site; none: only the written place is asked. */ floors?: FloorOption[]; floor?: string; setFloor?: (v: string) => void }) {
  const list = people.filter((p) => p.kind === kind);
  const person = list.find((p) => String(p.id) === personId);
  const onFloor = floors.length > 0 && floor !== "other";
  return (
    <>
        <input type="hidden" name="to_kind" value={kind} />
        <div role="radiogroup" aria-label="Give to" className="grid grid-cols-3 gap-2">
          {KINDS.map((k) => (
            <button key={k.v} type="button" role="radio" aria-checked={kind === k.v} onClick={() => { setKind(k.v); setPersonId(""); }}
              className={`flex min-h-24 flex-col items-center justify-center gap-1 rounded-2xl border-2 p-2 text-center transition ${kind === k.v ? "border-sand-400 bg-sand-100" : "border-slate-200 bg-white"}`}>
              <k.icon className="size-6 text-slate-700" aria-hidden />
              <span className="text-[15px] font-semibold leading-tight text-slate-900">{k.label}</span>
              <span className="text-xs text-slate-500">{k.note}</span>
            </button>
          ))}
        </div>

        {kind !== "site" && (
          <div className="space-y-3">
            {list.length > 0 && (
              <div>
                <label className="label" htmlFor="borrower_id">{kind === "employee" ? "Employee" : "Person"}</label>
                <select id="borrower_id" name="borrower_id" className="input" value={personId} onChange={(e) => setPersonId(e.target.value)}>
                  <option value="">+ New {kind === "employee" ? "employee" : "outside person"}</option>
                  {list.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.emp_no ? ` · ${p.emp_no}` : ""}{p.company_name ? ` · ${p.company_name}` : ""}{p.eid_no ? ` · EID ${p.eid_no}` : ""}</option>
                  ))}
                </select>
              </div>
            )}
            {!person && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="name">Full name{kind === "outside" ? " *" : ""}</label>
                  <input id="name" name="name" className="input" required={kind === "outside"} autoComplete="off" />
                </div>
                {kind === "employee" ? (
                  <div><label className="label" htmlFor="emp_no">Employee ID</label><input id="emp_no" name="emp_no" className="input" autoComplete="off" /></div>
                ) : (
                  <div><label className="label" htmlFor="eid_no">Emirates ID number</label><input id="eid_no" name="eid_no" className="input" inputMode="numeric" placeholder="784-XXXX-XXXXXXX-X" autoComplete="off" /></div>
                )}
                {kind === "outside" && <div><label className="label" htmlFor="company_name">Company (subcontractor)</label><input id="company_name" name="company_name" className="input" autoComplete="off" /></div>}
                <div><label className="label" htmlFor="phone">Phone</label><input id="phone" name="phone" className="input" inputMode="tel" autoComplete="off" /></div>
              </div>
            )}
            {kind === "employee" && !person && <p className="text-sm text-slate-500">Write the name, the employee ID, or both.</p>}
            {kind === "outside" && (
              <div>
                <label className="label" htmlFor="eid">Emirates ID photo{person?.has_eid ? " (on file; add a new one only to replace it)" : " *"}</label>
                <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 px-4 text-slate-700">
                  <Upload className="size-5" aria-hidden />
                  <PhotoInput id="eid" name="eid" accept="image/jpeg,image/png,image/webp,application/pdf" required={!person?.has_eid} className="min-w-0 flex-1 text-sm" />
                </label>
                <p className="mt-1 text-xs text-slate-500">Take a photo of the front of the card, then give the card back to the person. The photo is kept private; only store keepers and managers see it.</p>
              </div>
            )}
          </div>
        )}

        {floors.length > 0 && <FloorPick floors={floors} value={floor} onChange={setFloor} />}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="location">{onFloor ? "Room or area (optional)" : kind === "site" ? "Where on site *" : "Where it will be used"}</label>
            <Combo id="location" name="location" options={zones} placeholder={onFloor ? "e.g. Room 5" : "Building, floor or area"} required={kind === "site" && !onFloor} />
          </div>
          <div><label className="label" htmlFor="purpose">For what work</label><input id="purpose" name="purpose" className="input" placeholder="e.g. Block work, 2nd floor" /></div>
        </div>
    </>
  );
}

/** When the tools must be back: quick buttons, or a date. */
export function BackBy({ days, due, setDue, today }: { days: { d: number; date: string }[]; due: string; setDue: (d: string) => void; today: string }) {
  return (
    <>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {days.map((x) => (
          <button key={x.d} type="button" aria-pressed={due === x.date} onClick={() => setDue(x.date)}
            className={`min-h-12 rounded-2xl border-2 px-0.5 text-[13px] font-semibold min-[375px]:text-[15px] ${due === x.date ? "border-sand-400 bg-sand-100 text-slate-900" : "border-slate-200 bg-white text-slate-700"}`}>{DAYS[x.d]}</button>
        ))}
      </div>
      <div>
        <label className="label" htmlFor="expected_return">Return date *</label>
        <input id="expected_return" name="expected_return" type="date" min={today} value={due} onChange={(e) => setDue(e.target.value)} required className="input" />
      </div>
    </>
  );
}
