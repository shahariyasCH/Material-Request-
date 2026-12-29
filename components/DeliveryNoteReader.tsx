"use client";
import { useRef, useState } from "react";
import { Camera, LoaderCircle, Sparkles } from "lucide-react";
import PhotoInput from "@/components/PhotoInput";

type Line = { po_line_id: number; qty_delivered: number; qty_rejected: number | null; reject_reason: string | null; batch_date: string | null; expiry_date: string | null };
type Reading = { readable: boolean; dn_ref: string | null; lines: Line[]; unmatched: string[]; notes: string | null };

/** Shrinks a phone photo (often 4000px and several MB) to 1600px JPEG before it is sent. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || file), "image/jpeg", 0.85));
  } catch {
    return file;
  }
}

/** The photo box of the receive form, with "Read delivery note" that fills in the form from the photo. */
export default function DeliveryNoteReader({ poId, ready }: { poId: number; ready: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string; extra?: string[] } | null>(null);

  const set = (name: string, v: string | number | null | undefined) => {
    const el = document.querySelector<HTMLInputElement>(`[name="${name}"]`);
    if (!el || v === null || v === undefined || el.disabled) return false;
    el.value = String(v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.classList.add("ring-2", "ring-amber-300");
    return true;
  };

  async function read() {
    const file = input.current?.files?.[0];
    if (!file) { setMsg({ tone: "err", text: "Take or pick a photo of the delivery note first." }); input.current?.click(); return; }
    setBusy(true); setMsg(null);
    try {
      const fd = new FormData();
      fd.set("po_id", String(poId));
      fd.set("photo", new File([await shrink(file)], "delivery-note.jpg", { type: "image/jpeg" }));
      const res = await fetch("/api/delivery-note", { method: "POST", body: fd });
      const out = await res.json().catch(() => ({ ok: false, message: "The photo reader did not answer." }));
      if (!out.ok) { setMsg({ tone: "err", text: out.message }); return; }
      const r: Reading = out.reading;
      if (!r.readable) { setMsg({ tone: "err", text: r.notes || "This does not look like a readable delivery note. Fill in the form by hand." }); return; }
      if (r.dn_ref) set("dn_ref", r.dn_ref);
      const seen = new Set(r.lines.map((l) => l.po_line_id));
      // Lines the note does not mention: nothing delivered for them.
      document.querySelectorAll<HTMLInputElement>('input[name^="qty_"]').forEach((el) => {
        const id = Number(el.name.slice(4));
        if (!seen.has(id)) set(el.name, 0);
      });
      for (const l of r.lines) {
        set(`qty_${l.po_line_id}`, l.qty_delivered);
        if (l.qty_rejected) { set(`rej_${l.po_line_id}`, l.qty_rejected); set(`rr_${l.po_line_id}`, l.reject_reason || ""); }
        set(`batch_${l.po_line_id}`, l.batch_date);
        set(`exp_${l.po_line_id}`, l.expiry_date);
      }
      const extra = [...(r.unmatched.length ? [`On the note but not on this PO: ${r.unmatched.join(", ")}`] : []), ...(r.notes ? [r.notes] : [])];
      setMsg({ tone: r.lines.length ? "ok" : "warn", text: r.lines.length
        ? `Filled in ${r.lines.length} line${r.lines.length === 1 ? "" : "s"} from the photo (highlighted). Check every number against the goods before saving.`
        : "No PO line could be matched to the note. Fill in the form by hand.", extra });
    } catch {
      setMsg({ tone: "err", text: "Could not read the photo. Fill in the form by hand." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sm:col-span-3">
      <label className="label" htmlFor="photo">Photo of the delivery note {ready ? "" : "(optional)"}</label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <PhotoInput ref={input} id="photo" name="photo" accept="image/jpeg,image/png,image/webp" capture="environment" className="input sm:max-w-sm" onChange={() => setMsg(null)} />
        {ready && (
          <button type="button" className="btn" onClick={read} disabled={busy} aria-describedby="dn-help">
            {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
            {busy ? "Reading the photo…" : "Read delivery note and fill in"}
          </button>
        )}
      </div>
      <p id="dn-help" className="hint flex items-center gap-1"><Camera className="size-3.5" aria-hidden />
        {ready ? "On a phone this opens the camera. The quantities, delivery note number and dates are read from the photo for you to check." : "On a phone this opens the camera. The photo is kept with the GRN."}</p>
      {msg && (
        <div role="status" className={`mt-2 rounded-md px-3 py-2 text-sm ring-1 ${msg.tone === "ok" ? "bg-emerald-50 text-emerald-900 ring-emerald-200" : msg.tone === "warn" ? "bg-amber-50 text-amber-900 ring-amber-200" : "bg-red-50 text-red-800 ring-red-200"}`}>
          {msg.text}
          {msg.extra?.map((x) => <div key={x} className="mt-1 text-xs">{x}</div>)}
        </div>
      )}
    </div>
  );
}
