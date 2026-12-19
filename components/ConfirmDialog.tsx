"use client";
// The in-app confirm dialog (mr_confirm), built on Radix AlertDialog. Any form with data-confirm is held until confirmed.
// Attributes: data-confirm (message), data-confirm-title, data-confirm-ok, data-confirm-tone ("danger"),
// data-confirm-reason ("required" | "optional"): adds a reason box sent as the form's "reason" field.
import { AlertDialog } from "radix-ui";
import { AlertTriangle, HelpCircle } from "lucide-react";
import { useEffect, useState } from "react";

type Pending = { form: HTMLFormElement; submitter: HTMLButtonElement | null; title: string; message: string; ok: string; tone: string; reason: "" | "required" | "optional" };

export default function ConfirmDialog() {
  const [p, setP] = useState<Pending | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    function onSubmit(e: SubmitEvent) {
      const form = e.target as HTMLFormElement;
      if (!(form instanceof HTMLFormElement) || !form.dataset.confirm) return;
      if (form.dataset.confirmed === "1") {
        delete form.dataset.confirmed;
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setReason("");
      const sub = e.submitter as HTMLButtonElement | null;
      setP({
        form, submitter: sub && form.contains(sub) ? sub : null,
        title: form.dataset.confirmTitle || "Please confirm", message: form.dataset.confirm, ok: form.dataset.confirmOk || "Confirm",
        tone: form.dataset.confirmTone || "", reason: (form.dataset.confirmReason as Pending["reason"]) || "",
      });
    }
    window.addEventListener("submit", onSubmit, true);
    return () => window.removeEventListener("submit", onSubmit, true);
  }, []);

  const confirm = () => {
    if (!p || (p.reason === "required" && !reason.trim())) return;
    const f = p.form;
    if (p.reason) {
      let input = f.querySelector<HTMLInputElement>('input[name="reason"][data-from-confirm]');
      if (!input) {
        input = document.createElement("input");
        input.type = "hidden";
        input.name = "reason";
        input.dataset.fromConfirm = "1";
        f.appendChild(input);
      }
      input.value = reason.trim();
    }
    f.dataset.confirmed = "1";
    const sub = p.submitter;
    setP(null);
    f.requestSubmit(sub || undefined);
  };

  const danger = p?.tone === "danger";
  return (
    <AlertDialog.Root open={!!p} onOpenChange={(o) => !o && setP(null)}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="anim-overlay fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px]" />
        <AlertDialog.Content className="anim-content fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-white max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:p-6 shadow-pop ring-1 ring-slate-900/10 focus:outline-none">
          <div className="flex gap-4">
            <div className={`flex size-10 shrink-0 items-center justify-center rounded-full ${danger ? "bg-rose-50 text-rose-600" : "bg-indigo-50 text-indigo-600"}`}>
              {danger ? <AlertTriangle className="size-5" aria-hidden /> : <HelpCircle className="size-5" aria-hidden />}
            </div>
            <div className="min-w-0 flex-1">
              <AlertDialog.Title className="text-base font-semibold text-slate-900">{p?.title}</AlertDialog.Title>
              <AlertDialog.Description className="mt-1.5 text-sm whitespace-pre-line text-slate-600">{p?.message}</AlertDialog.Description>
              {p?.reason && (
                <div className="mt-4">
                  <label className="label" htmlFor="confirm-reason">Reason{p.reason === "required" ? "" : " (optional)"}</label>
                  <textarea id="confirm-reason" autoFocus className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
                </div>
              )}
            </div>
          </div>
          <div className="mt-6 flex justify-end gap-2 max-sm:[&_.btn]:flex-1">
            <AlertDialog.Cancel asChild><button type="button" className="btn">Go back</button></AlertDialog.Cancel>
            <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={confirm} disabled={p?.reason === "required" && !reason.trim()}>{p?.ok}</button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
