"use client";

export type FloorOption = { id: number; name: string };

/** One big button per floor, and "Other place". Real radio buttons, so a plain form sends them and a refused form keeps them. */
export default function FloorPick({ floors, value, onChange, start = "", label = "Which floor?" }: {
  floors: FloorOption[]; /** The id as text, "other", or "" (not chosen yet). */ value?: string; onChange?: (v: string) => void; start?: string; label?: string;
}) {
  const own = value !== undefined;
  return (
    <fieldset>
      <legend className="label">{label} *</legend>
      <input type="hidden" name="has_floors" value="1" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {[...floors.map((f) => ({ v: String(f.id), name: f.name })), { v: "other", name: "Other place" }].map((f) => (
          <label key={f.v} className="relative cursor-pointer">
            <input type="radio" name="floor" value={f.v} required className="peer absolute inset-0 size-full cursor-pointer opacity-0"
              {...(own ? { checked: value === f.v, onChange: () => onChange?.(f.v) } : { defaultChecked: start === f.v })} />
            <span className="flex min-h-14 items-center justify-center rounded-2xl border-2 border-slate-200 bg-white px-2 text-center text-[16px] font-semibold text-slate-900 peer-checked:border-sand-400 peer-checked:bg-sand-100 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-500">{f.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
