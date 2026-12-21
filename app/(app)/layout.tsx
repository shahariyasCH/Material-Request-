import { requireCtx } from "@/lib/auth";
import { val } from "@/lib/db";
import { approvableRequests, canAccounts, canDecidePo, canPage, poCanEdit } from "@/lib/queries";
import { ROLES } from "@/lib/shared";
import AppShell, { type NavItem } from "@/components/AppShell";
import { receivingSites, waitingPos } from "@/lib/receiving";
import { liveVersion } from "@/lib/live";
import LiveUpdates from "@/components/LiveUpdates";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  const count = (sql: string) => Number(val(sql, ctx.cid) || 0);
  // Owner/Admin sees every page; everyone else sees My Requests plus the pages ticked for them on the Users page.
  const nav: NavItem[] = [{ href: "/requests", label: w.isAdmin ? "Requests" : "My Requests", icon: "requests" }];
  if (canPage(w, "approvals")) {
    const n = approvableRequests(ctx.cid, w).length
      + (canDecidePo(ctx.cid, w) ? count("SELECT COUNT(*) FROM mr_pos WHERE company_id=? AND status='pending_approval'") : 0);
    nav.push({ href: "/approvals", label: "Approval Queue", icon: "approvals", count: n });
  }
  if (canPage(w, "pos")) {
    const toBuy = poCanEdit(w) ? count("SELECT COUNT(*) FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE r.company_id=? AND l.status='to_buy'") : 0;
    nav.push({ href: "/pos", label: "Purchase Orders", icon: "pos", count: toBuy });
  }
  if (canAccounts(w)) {
    // Proforma invoices received and not paid yet.
    const toPay = count(`SELECT COUNT(*) FROM mr_pos WHERE company_id=? AND proforma_at IS NOT NULL AND paid_at IS NULL
      AND status IN ('sent','confirmed','partially_delivered','fully_delivered','closed')`);
    nav.push({ href: "/accounts", label: "Accounts", icon: "accounts", count: toPay });
  }
  if (canPage(w, "receiving")) {
    nav.push({ href: "/receiving", label: "Receiving", icon: "receiving", count: waitingPos(ctx.cid, receivingSites(ctx.cid, w).map((s) => s.id)).length });
  }
  if (canPage(w, "suppliers")) nav.push({ href: "/suppliers", label: "Suppliers", icon: "suppliers" });
  if (canPage(w, "stock")) nav.push({ href: "/stock", label: "Stock", icon: "stock" });
  if (canPage(w, "reports")) nav.push({ href: "/reports", label: "History & Reports", icon: "reports" });
  if (canPage(w, "settings")) nav.push({ href: "/settings", label: "Settings", icon: "settings", group: "admin" });
  if (w.isAdmin) nav.push({ href: "/users", label: "Users", icon: "users", group: "admin" });
  if (canPage(w, "outbox")) nav.push({ href: "/outbox", label: "Outbox", icon: "outbox", group: "admin" });
  const roles = [...new Set(w.roles.map((r) => ROLES[r.role]))].join(", ") || "Requester";

  return (
    <AppShell nav={nav} companies={ctx.companies} cid={ctx.cid} user={{ name: w.name, email: w.email, roles, admin: w.isAdmin }}>
      {children}
      <LiveUpdates version={liveVersion(ctx.cid)} />
    </AppShell>
  );
}
