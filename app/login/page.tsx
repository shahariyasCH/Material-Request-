import { redirect } from "next/navigation";
import { ArrowRight, Check, CheckCircle2, ClipboardList, Mail, PackageCheck, ShieldCheck, Truck } from "lucide-react";
import { loginAction } from "@/app/actions";
import { currentCtx } from "@/lib/auth";
import { Flash } from "@/components/ui";
import PasswordField from "@/components/PasswordField";
import InstallApp from "@/components/InstallApp";

const FLOW = [
  { icon: ClipboardList, title: "Raise an MRF", short: "Request", text: "Site engineers request material or tools, line by line." },
  { icon: ShieldCheck, title: "Approve per line", short: "Approve", text: "Approvers decide each line, by app or one-click email." },
  { icon: Truck, title: "Buy what's missing", short: "Buy", text: "Free stock is used first; the rest goes on an LPO." },
  { icon: PackageCheck, title: "Receive and issue", short: "Receive", text: "GRN at the store, then issue to the exact location." },
];

/** The brand mark: same "P" tile as the sidebar and app icon. */
function Brand({ dark = false }: { dark?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-700 text-base font-bold text-white shadow-lg shadow-indigo-900/30 ring-1 ring-white/20">P</span>
      <span>
        <span className={`block text-base font-semibold leading-tight ${dark ? "text-white" : "text-slate-900"}`}>Procurement</span>
        <span className={`block text-xs ${dark ? "text-indigo-200/80" : "text-slate-500"}`}>Construction · Stores · Purchasing</span>
      </span>
    </div>
  );
}

/** A small, made-up request card that shows what the app tracks (decoration only). */
function PreviewCard() {
  const steps = ["Raised", "Approved", "LPO sent", "Delivered"];
  return (
    <div aria-hidden className="w-full max-w-sm rounded-2xl bg-white/[0.07] p-5 ring-1 ring-white/15 backdrop-blur-md">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-[11px] font-medium uppercase tracking-wider text-indigo-200/70">Material request</div>
          <div className="mt-0.5 font-semibold text-white">MRF-JVC · Cement, blocks, steel</div>
        </div>
        <span className="rounded-full bg-emerald-400/15 px-2.5 py-1 text-xs font-medium text-emerald-300 ring-1 ring-emerald-400/30">On track</span>
      </div>
      <ol className="mt-5 grid grid-cols-4 gap-2">
        {steps.map((s, i) => (
          <li key={s} className="min-w-0">
            <div className={`h-1.5 rounded-full ${i < 3 ? "bg-gradient-to-r from-indigo-400 to-sky-400" : "bg-white/15"}`} />
            <div className={`mt-2 flex items-center gap-1 truncate text-[11px] ${i < 3 ? "text-white" : "text-slate-400"}`}>
              {i < 3 && <Check className="size-3 shrink-0 text-sky-300" />}{s}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ err?: string; next?: string }> }) {
  if (await currentCtx()) redirect("/home");
  const sp = await searchParams;
  return (
    <main className="relative min-h-dvh overflow-hidden bg-slate-950 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:bg-slate-50">
      {/* Phones and tablets: the dark brand background sits behind the card. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 lg:hidden">
        <div className="absolute -right-32 -top-32 size-[420px] rounded-full bg-indigo-600/40 blur-3xl" />
        <div className="absolute -left-40 top-1/2 size-[380px] rounded-full bg-sky-500/25 blur-3xl" />
        <div className="absolute inset-0 bg-[radial-gradient(rgba(255,255,255,0.07)_1px,transparent_1px)] [background-size:22px_22px]" />
      </div>

      {/* Sign-in */}
      <section className="relative flex min-h-dvh flex-col px-5 sm:justify-center pb-8 pt-[max(2rem,env(safe-area-inset-top))] sm:px-10 sm:pt-12 lg:items-center lg:justify-center lg:px-12 lg:py-12">
        <div className="mx-auto w-full max-w-md lg:hidden">
          <Brand dark />
          <h1 className="mt-8 text-[28px] font-semibold leading-tight tracking-tight text-white sm:text-4xl">
            From site request to delivered, <span className="bg-gradient-to-r from-indigo-300 to-sky-300 bg-clip-text text-transparent">every step on record.</span>
          </h1>
        </div>

        <div className="mx-auto mt-8 w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl shadow-black/40 ring-1 ring-slate-900/5 sm:p-8 lg:mt-0 lg:max-w-[420px] lg:shadow-xl lg:shadow-slate-900/5">
          <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Welcome back</h2>
          <p className="mb-6 mt-1 text-sm text-slate-500">Sign in with your work email and password.</p>
          <Flash sp={sp} />
          <form action={loginAction} className="space-y-4">
            <input type="hidden" name="next" value={sp.next || ""} />
            <div>
              <label className="label" htmlFor="email">Email</label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-slate-400" aria-hidden />
                <input className="input h-12 rounded-xl pl-11 text-[15px]" id="email" name="email" type="email" inputMode="email" autoComplete="username"
                  autoCapitalize="none" spellCheck={false} required autoFocus placeholder="name@company.com" />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="password">Password</label>
              <PasswordField />
            </div>
            <button className="btn btn-primary group mt-2 h-12 w-full rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 text-[15px] text-white shadow-lg shadow-indigo-600/25 hover:from-indigo-500 hover:to-indigo-500" type="submit">
              Sign in <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </button>
          </form>
          <p className="mt-6 border-t border-slate-100 pt-5 text-xs leading-relaxed text-slate-500">
            No account yet? Ask your Owner/Admin to add you on the Users page.
          </p>
          <InstallApp className="mt-4 h-12 w-full justify-center rounded-xl" />
        </div>

        {/* Phones and tablets: the four steps as a compact strip under the card. */}
        <ol className="mx-auto mt-6 grid w-full max-w-md grid-cols-4 gap-2 lg:hidden">
          {FLOW.map((f, i) => (
            <li key={f.title} className="flex flex-col items-center gap-1.5 rounded-2xl bg-white/[0.06] px-1 py-3 text-center ring-1 ring-white/10">
              <f.icon className="size-5 text-indigo-200" aria-hidden />
              <span className="text-[11px] font-medium leading-tight text-slate-200"><span className="text-white/40">{i + 1} </span>{f.short}</span>
            </li>
          ))}
        </ol>
        <p className="mx-auto mt-auto flex w-full max-w-md items-center justify-center gap-2 pt-8 text-center text-xs text-slate-400 sm:mt-0 lg:hidden">
          <CheckCircle2 className="size-4 shrink-0 text-emerald-400" aria-hidden />Every change is logged, with who and when.
        </p>
      </section>

      {/* Computers: the brand panel. */}
      <aside className="relative hidden overflow-hidden bg-slate-950 p-12 text-white lg:flex lg:flex-col lg:justify-between xl:p-16">
        <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 size-[560px] rounded-full bg-indigo-600/35 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-48 -left-24 size-[460px] rounded-full bg-sky-500/20 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(rgba(255,255,255,0.06)_1px,transparent_1px)] [background-size:24px_24px]" />
        <div className="relative">
          <Brand dark />
          <h1 className="mt-10 max-w-lg text-4xl font-semibold leading-[1.15] tracking-tight xl:text-[44px]">
            From site request to delivered, <span className="bg-gradient-to-r from-indigo-300 to-sky-300 bg-clip-text text-transparent">every step on record.</span>
          </h1>
          <div className="mt-10"><PreviewCard /></div>
        </div>
        <ol className="relative mt-10 space-y-1">
          {FLOW.map((f, i) => (
            <li key={f.title} className="relative flex gap-4 pb-5 last:pb-0">
              {i < FLOW.length - 1 && <span aria-hidden className="absolute left-5 top-11 h-[calc(100%-2.75rem)] w-px bg-gradient-to-b from-white/25 to-white/5" />}
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15"><f.icon className="size-5 text-indigo-200" aria-hidden /></span>
              <div className="pt-0.5">
                <div className="text-sm font-semibold"><span className="mr-1.5 text-white/40">{i + 1}</span>{f.title}</div>
                <div className="text-sm text-slate-300">{f.text}</div>
              </div>
            </li>
          ))}
        </ol>
        <div className="relative mt-10 flex items-center gap-2 text-xs text-slate-300"><CheckCircle2 className="size-4 text-emerald-400" aria-hidden />Every change is logged in history, with who and when.</div>
      </aside>
    </main>
  );
}
