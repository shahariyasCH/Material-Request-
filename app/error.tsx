"use client";
import { useEffect } from "react";
import { House, RotateCw, WifiOff } from "lucide-react";
import { noteCrash } from "@/components/FormKeeper";

/** Something failed while opening a page (the database or the connection for a moment): plain words and a way on. */
export default function ErrorPage({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); noteCrash(); window.dispatchEvent(new Event("mr-stop")); }, [error]);
  return (
    <div className="mx-auto flex min-h-[70dvh] max-w-md flex-col items-center justify-center px-5 text-center">
      <span className="grid size-16 place-items-center rounded-2xl bg-amber-50 text-amber-700"><WifiOff className="size-8" aria-hidden /></span>
      <h1 className="mt-5 text-2xl font-semibold text-slate-900">This page did not open</h1>
      <p className="mt-2 text-base text-slate-600">Wait a few seconds, then tap Try again. If you were saving something, what you typed is kept: send it again. It will not be saved twice.</p>
      <button type="button" onClick={() => window.location.reload()} className="btn btn-primary mt-6 min-h-14 w-full justify-center rounded-2xl text-base"><RotateCw className="size-5" aria-hidden />Try again</button>
      <a href="/home" className="btn mt-3 min-h-14 w-full justify-center rounded-2xl text-base"><House className="size-5" aria-hidden />Go to Home</a>
      {error.digest && <p className="mt-5 text-xs text-slate-500">If it keeps happening, tell your Owner/Admin this code: {error.digest}</p>}
    </div>
  );
}
