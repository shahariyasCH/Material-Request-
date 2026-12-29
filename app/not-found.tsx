import Link from "next/link";
import { House, SearchX } from "lucide-react";

export const metadata = { title: "Not found" };

/** A wrong or old link, or something this person may not open. */
export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-[70dvh] max-w-md flex-col items-center justify-center px-5 text-center">
      <span className="grid size-16 place-items-center rounded-2xl bg-indigo-50 text-indigo-700"><SearchX className="size-8" aria-hidden /></span>
      <h1 className="mt-5 text-2xl font-semibold text-slate-900">Nothing here</h1>
      <p className="mt-2 text-base text-slate-600">The link is old or wrong, or this page is not open to your account.</p>
      <Link href="/home" className="btn btn-primary mt-6 min-h-14 w-full justify-center rounded-2xl text-base"><House className="size-5" aria-hidden />Go to Home</Link>
    </div>
  );
}
