"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Dialog, DropdownMenu } from "radix-ui";
import { Select } from "@base-ui/react/select";
import {
  BarChart3, Boxes, Ellipsis, Plus, Building2, PackageCheck, Truck, Check, ChevronsUpDown, ClipboardCheck, FileText, Inbox, LogOut, Menu, Settings, ShoppingCart, Users, Wallet, X,
} from "lucide-react";
import { logoutAction, switchCompanyAction } from "@/app/actions";
import StackLabels from "./StackLabels";

const ICONS = { requests: FileText, approvals: ClipboardCheck, pos: ShoppingCart, accounts: Wallet, receiving: PackageCheck, suppliers: Truck, stock: Boxes, reports: BarChart3, settings: Settings, users: Users, outbox: Inbox };
export type NavItem = { href: string; label: string; icon: keyof typeof ICONS; count?: number; group?: "admin" };

type Props = {
  nav: NavItem[]; companies: { id: number; name: string }[]; cid: number;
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
    const active = path === t.href || path.startsWith(`${t.href}/`);
    return (
      <Link key={t.href} href={t.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
        className={`group flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors max-lg:min-h-12 max-lg:text-[15px] ${active ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-900/[0.06]" : "text-slate-600 hover:bg-slate-900/[0.04] hover:text-slate-900"}`}>
        <Icon className={`size-[18px] ${active ? "text-indigo-600" : "text-slate-400 group-hover:text-slate-500"}`} aria-hidden />
        <span className="flex-1">{t.label}</span>
        {t.count ? <span className={`rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums ${active ? "bg-indigo-50 text-indigo-700" : "bg-slate-200/70 text-slate-600"}`}>{t.count}</span> : null}
      </Link>
    );
  });
  const main = nav.filter((n) => !n.group);
  const admin = nav.filter((n) => n.group === "admin");
  return (
    <nav aria-label="Material Requests" className="space-y-6">
      <div className="space-y-0.5">{render(main)}</div>
      {admin.length > 0 && (
        <div>
          <div className="mb-1.5 px-2.5 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">Admin</div>
          <div className="space-y-0.5">{render(admin)}</div>
        </div>
      )}
    </nav>
  );
}

function UserMenu({ user }: { user: Props["user"] }) {
  const logout = useRef<HTMLFormElement>(null);
  return (
    <>
      <form ref={logout} action={logoutAction} className="hidden" />
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="flex w-full cursor-pointer items-center gap-3 rounded-xl p-2 text-left hover:bg-slate-900/[0.04] focus-visible:outline-2 focus-visible:outline-indigo-600" aria-label="Account menu">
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
    <Link href="/requests" className="flex items-center gap-2.5 px-1">
      <span className="flex size-8 items-center justify-center rounded-lg bg-slate-900 text-[13px] font-bold tracking-tight text-white">MR</span>
      <span className="leading-tight">
        <span className="block text-sm font-semibold text-slate-900">Material Requests</span>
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
      <UserMenu user={props.user} />
    </div>
  );
}

const SHORT: Record<string, string> = { "/requests": "Requests", "/approvals": "Approvals", "/pos": "Orders", "/accounts": "Accounts", "/receiving": "Receiving", "/suppliers": "Suppliers", "/stock": "Stock", "/reports": "Reports" };

/** Phones and tablets: the person's first three pages, New request and the full menu, in thumb reach. */
function TabBar({ nav }: { nav: NavItem[] }) {
  const path = usePathname();
  const shown = nav.filter((n) => !n.group).slice(0, 3);
  const rest = nav.some((n) => !shown.includes(n) && n.count);
  const cls = (on: boolean) => `relative flex h-[60px] min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium ${on ? "text-indigo-700" : "text-slate-600"}`;
  const tabs = shown.map((t) => {
    const Icon = ICONS[t.icon];
    const on = path !== "/requests/new" && (path === t.href || path.startsWith(`${t.href}/`));
    return (
      <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={cls(on)}>
        <span className="relative"><Icon className="size-[22px]" aria-hidden />
          {t.count ? <span className="absolute -top-1.5 left-3.5 min-w-[18px] rounded-full bg-rose-600 px-1 text-center text-[10px] leading-[18px] font-semibold text-white tabular-nums">{t.count > 99 ? "99+" : t.count}</span> : null}</span>
        <span className="max-w-full truncate">{SHORT[t.href] || t.label}</span>
      </Link>
    );
  });
  const make = (
    <Link key="new" href="/requests/new" aria-current={path === "/requests/new" ? "page" : undefined} className={cls(path === "/requests/new")} aria-label="New request">
      <span className="flex size-9 items-center justify-center rounded-full bg-indigo-600 text-white"><Plus className="size-5" aria-hidden /></span>
      <span className="-mt-0.5">New</span>
    </Link>
  );
  tabs.splice(Math.min(2, tabs.length), 0, make); // in the middle
  return (
    <nav aria-label="Quick menu" className="tabbar no-print fixed inset-x-0 bottom-0 z-30 flex border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] lg:hidden">
      {tabs}
      <Dialog.Trigger className={cls(false)} aria-label="More pages">
        <span className="relative"><Ellipsis className="size-[22px]" aria-hidden />{rest && <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-rose-600" />}</span>
        <span>More</span>
      </Dialog.Trigger>
    </nav>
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

export default function AppShell(props: Props) {
  const [open, setOpen] = useState(false);
  useFreshOnBack();
  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="no-print fixed inset-y-0 left-0 hidden w-64 border-r border-slate-200/80 bg-slate-50/80 lg:block">
        <SidebarBody props={props} />
      </aside>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <header className="no-print sticky top-0 z-30 flex items-center gap-3 border-b border-slate-200 bg-white/90 px-4 py-2.5 backdrop-blur lg:hidden">
          <Dialog.Trigger className="btn btn-ghost btn-sm" aria-label="Open menu"><Menu className="size-5" aria-hidden /></Dialog.Trigger>
          <Brand />
        </header>
        <TabBar nav={props.nav} />
        <Dialog.Portal>
          <Dialog.Overlay className="anim-overlay fixed inset-0 z-40 bg-slate-900/40 lg:hidden" />
          <Dialog.Content className="anim-drawer fixed inset-y-0 left-0 z-50 w-[min(20rem,86vw)] bg-slate-50 pb-[env(safe-area-inset-bottom)] shadow-pop focus:outline-none lg:hidden">
            <Dialog.Title className="sr-only">Menu</Dialog.Title>
            <Dialog.Close className="btn btn-ghost btn-sm absolute top-4 right-3" aria-label="Close menu"><X className="size-4" aria-hidden /></Dialog.Close>
            <SidebarBody props={props} onNavigate={() => setOpen(false)} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <main className="mx-auto min-w-0 max-w-[1280px] px-4 py-4 sm:px-6 sm:py-6 lg:px-10 lg:py-8">{props.children}<StackLabels /></main>
    </div>
  );
}
