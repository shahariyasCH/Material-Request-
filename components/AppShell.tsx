"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Dialog, DropdownMenu } from "radix-ui";
import { Select } from "@base-ui/react/select";
import { Building2, Check, ChevronLeft, ChevronsUpDown, House, LogOut, Settings, X } from "lucide-react";
import { logoutAction, switchCompanyAction } from "@/app/actions";
import StackLabels from "./StackLabels";
import FormKeeper from "./FormKeeper";
import BusyFeedback from "@/components/BusyFeedback";
import AgentOrb from "@/components/AgentOrb";
import InstallApp, { useServiceWorker } from "./InstallApp";
import NotifyButton from "./NotifyButton";

import { ICONS } from "./icons";
import type { NavItem } from "@/lib/nav";
export type { NavItem };

type Props = {
  nav: NavItem[]; companies: { id: number; name: string }[]; cid: number; raise?: boolean;
  user: { name: string; email: string; roles: string; admin: boolean }; children: React.ReactNode;
};

function initials(name: string) {
  return name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
}

function CompanySwitcher({ companies, cid }: { companies: Props["companies"]; cid: number }) {
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const items = companies.map((c) => ({ value: String(c.id), label: c.name }));
  return (
    <form ref={form} action={switchCompanyAction}>
      <input ref={input} type="hidden" name="company_id" defaultValue={cid} />
      <Select.Root items={items} defaultValue={String(cid)} onValueChange={(v) => {
        if (!v || !input.current) return;
        input.current.value = String(v);
        form.current?.requestSubmit();
      }}>
        <Select.Trigger aria-label="Company" className="flex w-full cursor-pointer items-center gap-3 rounded-xl bg-white p-2 text-left shadow-xs ring-1 ring-slate-900/[0.08] hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-indigo-600">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-700 text-white"><Building2 className="size-4" aria-hidden /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-medium text-slate-500">Company</span>
            <Select.Value className="block truncate text-sm font-semibold text-slate-900" />
          </span>
          <Select.Icon><ChevronsUpDown className="size-4 text-slate-400" aria-hidden /></Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner className="z-50 outline-none" sideOffset={6} alignItemWithTrigger={false}>
            <Select.Popup className="pop min-w-[var(--anchor-width)] origin-[var(--transform-origin)] transition-[transform,opacity] duration-100 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
              <Select.List>
                {items.map((c) => (
                  <Select.Item key={c.value} value={c.value} className="pop-item grid grid-cols-[1rem_1fr] gap-2">
                    <Select.ItemIndicator className="col-start-1"><Check className="size-4 text-indigo-600" aria-hidden /></Select.ItemIndicator>
                    <Select.ItemText className="col-start-2">{c.label}</Select.ItemText>
                  </Select.Item>
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </form>
  );
}

function NavLinks({ nav, onNavigate }: { nav: NavItem[]; onNavigate?: () => void }) {
  const path = usePathname();
  const render = (items: NavItem[]) => items.map((t) => {
    const Icon = ICONS[t.icon];
    const base = t.href.split("?")[0];
    const active = path === base || (base !== "/home" && path.startsWith(`${base}/`));
    return (
      <Link key={t.href} href={t.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
        className={`group flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors max-lg:min-h-12 max-lg:text-[15px] ${active ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-900/[0.06]" : "text-slate-600 hover:bg-slate-900/[0.04] hover:text-slate-900"}`}>
        <Icon className={`size-[18px] ${active ? "text-indigo-600" : "text-slate-400 group-hover:text-slate-500"}`} aria-hidden />
        <span className="flex-1">{t.label}</span>
        {t.count ? <span className={`rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums ${active ? "bg-indigo-50 text-indigo-700" : "bg-slate-200/70 text-slate-600"}`}>{t.count}</span> : null}
      </Link>
    );
  });
  const main: NavItem[] = [{ href: "/home", label: "Home", icon: "home", about: "" }, ...nav.filter((n) => !n.group)];
  const groups = ([["stock", "Stock"], ["accounts", "Accounts"], ["admin", "Admin"]] as const)
    .map(([g, title]) => ({ title, items: nav.filter((n) => n.group === g) })).filter((g) => g.items.length > 0);
  return (
    <nav aria-label="Procurement" className="space-y-6">
      <div className="space-y-0.5">{render(main)}</div>
      {groups.map((g) => (
        <div key={g.title}>
          <div className="mb-1.5 px-2.5 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">{g.title}</div>
          <div className="space-y-0.5">{render(g.items)}</div>
        </div>
      ))}
    </nav>
  );
}

function UserMenu({ user }: { user: Props["user"] }) {
  const logout = useRef<HTMLFormElement>(null);
  return (
    <>
      <form ref={logout} action={logoutAction} className="hidden" />
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="flex w-full cursor-pointer items-center gap-3 rounded-xl p-2 text-left hover:bg-slate-900/[0.04] focus-visible:outline-2 focus-visible:outline-indigo-600">
          <span className="sr-only">Account menu: </span>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-semibold text-white">{initials(user.name)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-slate-900">{user.name}{user.admin ? " · Owner/Admin" : ""}</span>
            <span className="block truncate text-xs text-slate-500">{user.roles}</span>
          </span>
          <ChevronsUpDown className="size-4 text-slate-400" aria-hidden />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content side="top" align="start" sideOffset={6} className="pop z-50 w-64">
            <div className="px-2.5 py-2">
              <div className="truncate text-sm font-semibold text-slate-900">{user.name}</div>
              <div className="truncate text-xs text-slate-500">{user.email}</div>
            </div>
            <DropdownMenu.Separator className="my-1 h-px bg-slate-100" />
            <DropdownMenu.Item className="pop-item" onSelect={() => logout.current?.requestSubmit()}>
              <LogOut className="size-4 text-slate-400" aria-hidden /> Sign out
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  );
}

function Brand() {
  return (
    <Link href="/home" className="flex items-center gap-2.5 px-1">
      <span className="flex size-8 items-center justify-center rounded-lg bg-slate-900 text-[13px] font-bold tracking-tight text-white">P</span>
      <span className="leading-tight">
        <span className="block text-sm font-semibold text-slate-900">Procurement</span>
        <span className="block text-[11px] text-slate-500">Construction</span>
      </span>
    </Link>
  );
}

function SidebarBody({ props, onNavigate }: { props: Props; onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col gap-5 p-4">
      <Brand />
      <CompanySwitcher companies={props.companies} cid={props.cid} />
      <div className="flex-1 overflow-y-auto"><NavLinks nav={props.nav} onNavigate={onNavigate} /></div>
      <NotifyButton />
      <InstallApp className="btn-sm w-full justify-center" />
      <UserMenu user={props.user} />
    </div>
  );
}

/**
 * Back/Forward must never show an old copy of a page (e.g. a "Close request" button on a request already closed).
 * In-app Back: ask the server again. A page the browser restored from its own back/forward cache: reload it.
 */
function useFreshOnBack() {
  const router = useRouter();
  useEffect(() => {
    const onPop = () => router.refresh();
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) window.location.reload(); };
    window.addEventListener("popstate", onPop);
    window.addEventListener("pageshow", onShow);
    return () => { window.removeEventListener("popstate", onPop); window.removeEventListener("pageshow", onShow); };
  }, [router]);
}

/** "Saturday, 26 December" in Dubai time. */
function today() {
  const d = new Date();
  const wd = d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "Asia/Dubai" });
  const dm = d.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Asia/Dubai" });
  return `${wd}, ${dm}`;
}

/** The page's own title (its h1), shown big in the phone's top bar; the nav name until the page has drawn. */
function usePageTitle(nav: NavItem[]) {
  const path = usePathname();
  const fallback = path === "/home" ? "Procurement" : nav.find((n) => path === n.href.split("?")[0] || path.startsWith(`${n.href.split("?")[0]}/`))?.label || "Procurement";
  const [title, setTitle] = useState(fallback);
  useEffect(() => {
    const main = document.querySelector("main");
    // The title text only, without a status badge or other pieces drawn inside the heading.
    const read = () => {
      const h = document.querySelector("main .page-title");
      const own = h ? [...h.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim() : "";
      setTitle(own || h?.textContent?.trim() || fallback);
    };
    read();
    if (!main) return;
    const mo = new MutationObserver(read);
    mo.observe(main, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [path, fallback]);
  return title;
}

/** Phones and tablets: Home, the page title with a greeting, and the gear for company, install and sign out. */
function PhoneBar({ props }: { props: Props }) {
  const path = usePathname();
  const title = usePageTitle(props.nav);
  const [date, setDate] = useState("");
  useEffect(() => setDate(today()), []);
  const first = props.user.name.split(/\s+/)[0];
  // Inner pages (a request, a new form, a chat) get a Back arrow to the list they came from; the list pages get Home.
  const parts = path.split("/").filter(Boolean);
  const inner = parts.length > 1;
  const has = (h: string) => props.nav.some((n) => n.href.split("?")[0] === h);
  // Someone without the list page (a store keeper on an LPO) goes back to a page they do have.
  const others: Record<string, string[]> = { pos: ["/receiving", "/accounts", "/approvals"], requests: ["/approvals", "/issue", "/receiving", "/accounts"], suppliers: ["/accounts"], tools: ["/receiving", "/stock", "/reports", "/agents"], stock: ["/issue"] };
  const back = !inner ? "/home" : has(`/${parts[0]}`) ? "/" + parts.slice(0, parts[1] === "do" ? 1 : -1).join("/") : (others[parts[0]] || []).find(has) || "/home";
  const logout = useRef<HTMLFormElement>(null);
  return (
    <Dialog.Root>
      <header className="no-print sticky top-0 z-30 bg-[var(--page-bg)]/90 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2 px-3 py-3">
          {path === "/home"
            ? <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-indigo-700 font-display text-lg font-bold text-white" aria-hidden>P</span>
            : inner
              ? <Link href={back} aria-label="Back" className="grid size-11 shrink-0 place-items-center rounded-full text-indigo-700 hover:bg-white"><ChevronLeft className="size-8" aria-hidden /></Link>
              : <Link href="/home" aria-label="Home" className="grid size-11 shrink-0 place-items-center rounded-full text-indigo-700 hover:bg-white"><House className="size-7" aria-hidden /></Link>}
          <div className="min-w-0 flex-1 px-1">
            <div aria-hidden className={`line-clamp-2 font-display leading-tight font-semibold break-words text-slate-900 ${title.length > 16 ? "text-[21px]" : "text-[26px]"}`}>{title}</div>
            {!inner && <div className="truncate text-sm text-slate-500">Hello, {first}{date ? ` · ${date}` : ""}</div>}
          </div>
          <Dialog.Trigger aria-label="Account, company and sign out" className="grid size-11 shrink-0 place-items-center rounded-full text-indigo-700 hover:bg-white">
            <Settings className="size-7" aria-hidden />
          </Dialog.Trigger>
        </div>
      </header>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-40 bg-slate-900/40 lg:hidden" />
        <Dialog.Content className="anim-sheet fixed inset-x-0 bottom-0 z-50 space-y-4 rounded-t-3xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-pop focus:outline-none lg:hidden">
          <div className="flex items-start gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-full bg-indigo-700 text-base font-semibold text-white">{initials(props.user.name)}</span>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-lg font-semibold text-slate-900">{props.user.name}</Dialog.Title>
              <Dialog.Description className="truncate text-sm text-slate-500">{props.user.email} · {props.user.admin ? "Owner/Admin" : props.user.roles}</Dialog.Description>
            </div>
            <Dialog.Close aria-label="Close" className="grid size-11 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700"><X className="size-5" aria-hidden /></Dialog.Close>
          </div>
          {props.companies.length > 1 && <CompanySwitcher companies={props.companies} cid={props.cid} />}
          <NotifyButton />
          <InstallApp className="min-h-14 w-full justify-center rounded-2xl text-base" />
          <form ref={logout} action={logoutAction}>
            <button type="submit" className="flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-slate-100 text-base font-semibold text-slate-800 hover:bg-slate-200">
              <LogOut className="size-5" aria-hidden />Sign out
            </button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function AppShell(props: Props) {
  useFreshOnBack();
  useServiceWorker();
  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="no-print fixed inset-y-0 left-0 hidden w-64 border-r border-slate-200/80 bg-white/60 lg:block">
        <SidebarBody props={props} />
      </aside>
      <PhoneBar props={props} />
      <main className={`mx-auto min-w-0 max-w-[1280px] px-4 pt-1 sm:px-6 lg:px-10 lg:pt-8 ${props.user.admin ? "pb-28" : "pb-6 lg:pb-8"}`}>{props.children}<StackLabels /><Suspense fallback={null}><FormKeeper /></Suspense><Suspense fallback={null}><BusyFeedback /></Suspense></main>
      {props.user.admin && <AgentOrb name={props.user.name} />}
    </div>
  );
}
