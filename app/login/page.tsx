import { redirect } from "next/navigation";
import { CheckCircle2, ClipboardList, PackageCheck, ShieldCheck, Truck } from "lucide-react";
import { loginAction } from "@/app/actions";
import { currentCtx } from "@/lib/auth";
import { Flash } from "@/components/ui";

const FLOW = [
  { icon: ClipboardList, title: "Raise an MRF", text: "Site engineers request material or tools, line by line." },
  { icon: ShieldCheck, title: "Approve per line", text: "Approvers decide each line, by app or one-click email." },
  { icon: Truck, title: "Buy what's missing", text: "Free stock is used first; the rest goes on an LPO." },
  { icon: PackageCheck, title: "Receive and issue", text: "GRN at the store, then issue to the exact location." },
];

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ err?: string; next?: string }> }) {
  if (await currentCtx()) redirect("/requests");
  const sp = await searchParams;
  return (
    <main className="grid min-h-screen lg:grid-cols-[1fr_1.05fr]">
      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm">
          <div className="mb-10 flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white shadow-xs">MR</span>
            <span className="text-[15px] font-semibold text-slate-900">Material Requests</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Sign in</h1>
          <p className="mb-8 mt-1 text-sm text-slate-500">Use your work email and password.</p>
          <Flash sp={sp} />
          <form action={loginAction} className="space-y-5">
            <input type="hidden" name="next" value={sp.next || ""} />
            <div>
              <label className="label" htmlFor="email">Email</label>
              <input className="input" id="email" name="email" type="email" autoComplete="username" required autoFocus placeholder="name@company.com" />
            </div>
            <div>
              <label className="label" htmlFor="password">Password</label>
              <input className="input" id="password" name="password" type="password" autoComplete="current-password" required />
            </div>
            <button className="btn btn-primary h-10 w-full" type="submit">Sign in</button>
          </form>
          <p className="mt-10 text-xs text-slate-400">Ask an admin to add you on the Users page if you don&apos;t have an account.</p>
        </div>
      </div>
      <aside className="relative hidden overflow-hidden bg-slate-950 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 size-[520px] rounded-full bg-indigo-600/30 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-48 -left-24 size-[420px] rounded-full bg-sky-500/20 blur-3xl" />
        <div className="relative">
          <div className="text-[13px] font-medium text-indigo-300">Construction · Stores · Purchasing</div>
          <h2 className="mt-3 max-w-md text-3xl font-semibold leading-tight tracking-tight">From site request to delivered, every step on record.</h2>
        </div>
        <ol className="relative space-y-5">
          {FLOW.map((f, i) => (
            <li key={f.title} className="flex gap-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15"><f.icon className="size-5 text-indigo-200" aria-hidden /></span>
              <div>
                <div className="text-sm font-semibold"><span className="mr-1.5 text-white/40">{i + 1}</span>{f.title}</div>
                <div className="text-sm text-slate-400">{f.text}</div>
              </div>
            </li>
          ))}
        </ol>
        <div className="relative flex items-center gap-2 text-xs text-slate-400"><CheckCircle2 className="size-4 text-emerald-400" aria-hidden />Every change is logged in history, with who and when.</div>
      </aside>
    </main>
  );
}
