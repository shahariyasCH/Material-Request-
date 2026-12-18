import { requireCtx } from "@/lib/auth";
import { val } from "@/lib/db";
import { approvableRequests, canApproveRequests, canDecidePo, canManage, canReports, canSeePos, canSeeSuppliers, canSettings, isStoreKeeper, poCanEdit, seesAll } from "@/lib/queries";
import { ROLES } from "@/lib/shared";
import AppShell, { type NavItem } from "@/components/AppShell";
import { receivingSites, waitingPos } from "@/lib/receiving";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  const count = (sql: string) => Number(val(sql, ctx.cid) || 0);
  const nav: NavItem[] = [{ href: "/requests", label: "Requests", icon: "requests" }];
  if (canApproveRequests(w) || canDecidePo(ctx.cid, w)) {
    const n = approvableRequests(ctx.cid, w).length
      + (canDecidePo(ctx.cid, w) ? count("SELECT COUNT(*) FROM mr_pos WHERE company_id=? AND status='pending_approval'") : 0);
    nav.push({ href: "/approvals", label: "Approval Queue", icon: "approvals", count: n });
  }
  if (canSeePos(w)) {
    const toBuy = poCanEdit(w) ? count("SELECT COUNT(*) FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE r.company_id=? AND l.status='to_buy'") : 0;
    nav.push({ href: "/pos", label: "Purchase Orders", icon: "pos", count: toBuy });
  }
  if (canManage(w) || isStoreKeeper(w)) {
    nav.push({ href: "/receiving", label: "Receiving", icon: "receiving", count: waitingPos(ctx.cid, receivingSites(ctx.cid, w).map((s) => s.id)).length });
  }
  if (canSeeSuppliers(w)) nav.push({ href: "/suppliers", label: "Suppliers", icon: "suppliers" });
  if (canManage(w) || isStoreKeeper(w) || seesAll(w)) nav.push({ href: "/stock", label: "Stock", icon: "stock" });
  if (canReports(w)) nav.push({ href: "/reports", label: "History & Reports", icon: "reports" });
  if (canSettings(w)) nav.push({ href: "/settings", label: "Settings", icon: "settings", group: "admin" });
  if (w.isAdmin) nav.push({ href: "/users", label: "Users", icon: "users", group: "admin" });
  if (w.isAdmin || canSettings(w)) nav.push({ href: "/outbox", label: "Outbox", icon: "outbox", group: "admin" });
  const roles = [...new Set(w.roles.map((r) => ROLES[r.role]))].join(", ") || "Requester";

  return (
    <AppShell nav={nav} companies={ctx.companies} cid={ctx.cid} user={{ name: w.name, email: w.email, roles, admin: w.isAdmin }}>
      {children}
    </AppShell>
  );
}
