// The person's places in the app, with what is waiting in each: the Home screen's cards and the computer's side menu.
// Owner/Admin sees every page; everyone else sees My Requests plus the pages ticked for them on the Users page.
// Strict: Accounts people see only the Accounts page; store keepers only their store work.
import { cache } from "react";
import { val } from "@/lib/db";
import type { AppCtx } from "@/lib/auth";
import { accountsOnly, approvableRequests, canAccounts, canDecidePo, canPage, isStoreKeeper, poCanEdit, unsentPos, unsentText } from "@/lib/queries";
import { issueQueue, receivingSites, waitingPos } from "@/lib/receiving";
import { AGENT_NAME } from "@/lib/shared";
import { toolCounts } from "@/lib/tools";

export type NavIcon = "home" | "requests" | "approvals" | "pos" | "accounts" | "receiving" | "issue" | "tools" | "suppliers" | "stock" | "reports" | "settings" | "users" | "outbox" | "ai";
export type NavItem = { href: string; label: string; icon: NavIcon; count?: number; group?: "stock" | "accounts" | "admin"; about: string; waiting?: string };

/** Cached per request, so the layout and the Home page share one set of counts. */
export const buildNav = cache(async (ctx: AppCtx): Promise<NavItem[]> => {
  const w = ctx.who;
  const count = async (sql: string) => Number(await val(sql, ctx.cid) || 0);
  const nav: NavItem[] = accountsOnly(w) ? [] : [{ href: "/requests", label: w.isAdmin ? "Requests" : "My Requests", icon: "requests", about: w.isAdmin ? "Every material request" : "What you asked for" }];
  const stores = isStoreKeeper(w) || canPage(w, "receiving") || canPage(w, "issue") ? (await receivingSites(ctx.cid, w)).map((s) => s.id) : [];
  // Every count at once (they do not depend on each other), not one after another.
  const zero = Promise.resolve(0);
  const [toCheck, toApprove, posToDecide, toBuy, unsent, toPay, expected, toIssue, tools] = await Promise.all([
    isStoreKeeper(w) && !w.isAdmin && stores.length ? val(
      `SELECT COUNT(DISTINCT r.id) FROM mr_requests r JOIN mr_request_lines l ON l.request_id=r.id
       WHERE r.company_id=? AND r.is_draft=0 AND r.closed_at IS NULL AND l.status='approved_stock_check' AND r.site_id IN (${stores.map(() => "?").join(",")})`,
      ctx.cid, ...stores).then((n) => Number(n || 0)) : zero,
    canPage(w, "approvals") ? approvableRequests(ctx.cid, w).then((l) => l.length) : zero,
    canPage(w, "approvals") ? canDecidePo(ctx.cid, w).then((ok) => ok ? count("SELECT COUNT(*) FROM mr_pos WHERE company_id=? AND status='pending_approval'") : 0) : zero,
    canPage(w, "pos") && poCanEdit(w) ? count("SELECT COUNT(*) FROM mr_request_lines l JOIN mr_requests r ON r.id=l.request_id WHERE r.company_id=? AND l.status='to_buy'") : zero,
    canPage(w, "pos") && poCanEdit(w) ? unsentPos(ctx.cid).then((l) => l.length) : zero,
    canAccounts(w) ? count(`SELECT COUNT(*) FROM mr_pos WHERE company_id=? AND proforma_at IS NOT NULL AND paid_at IS NULL
      AND status IN ('sent','confirmed','partially_delivered','fully_delivered','closed')`) : zero,
    canPage(w, "receiving") ? waitingPos(ctx.cid, stores).then((l) => l.length) : zero,
    canPage(w, "issue") ? issueQueue(ctx.cid, stores).then((l) => l.length) : zero,
    canPage(w, "issue") ? toolCounts(ctx.cid, stores) : null,
  ]);
  if (isStoreKeeper(w) && !w.isAdmin) nav.push({ href: "/requests?tab=tasks", label: "Stock Check", icon: "approvals", count: toCheck, group: "stock", about: "Check what the store has", waiting: "to check" });
  if (canPage(w, "approvals")) nav.push({ href: "/approvals", label: "Approvals", icon: "approvals", count: toApprove + posToDecide, about: "Approve or reject", waiting: "to approve" });
  if (canPage(w, "pos")) nav.push({ href: "/pos", label: "Purchase Orders", icon: "pos", about: "LPOs to suppliers",
    // The number is the items to buy, with the unsent LPOs named after it (short, to fit a phone); with nothing to buy it is the unsent LPOs.
    ...(toBuy || !unsent ? { count: toBuy, waiting: unsent ? `to buy · ${unsent} ${unsentText(unsent).replace(/ yet$/, "")}` : "to buy" } : { count: unsent, waiting: unsentText(unsent) }) });
  if (canAccounts(w)) nav.push({ href: "/accounts", label: "Accounts", icon: "accounts", count: toPay, group: "accounts", about: "Pay suppliers", waiting: "to pay" });
  if (canPage(w, "receiving")) nav.push({ href: "/receiving", label: "Receiving", icon: "receiving", count: expected, about: "Deliveries at the store", waiting: "expected" });
  if (canPage(w, "issue")) nav.push({ href: "/issue", label: "Issue to Site", icon: "issue", count: toIssue, group: "stock", about: "Give items to the site", waiting: "to issue" });
  if (tools) nav.push({ href: "/tools", label: "Tools", icon: "tools", group: "stock", about: "Give out, return, complaints",
    // Late tools first, with the open complaints named after them; with nothing late it is the complaints.
    ...(tools.late ? { count: tools.late, waiting: `late to come back${tools.complaints ? ` · ${tools.complaints} complaint${tools.complaints === 1 ? "" : "s"}` : ""}` }
      : { count: tools.complaints, waiting: tools.complaints === 1 ? "tool complaint" : "tool complaints" }) });
  if (canPage(w, "stock")) nav.push({ href: "/stock", label: "Stock", icon: "stock", group: "stock", about: "What each store has" });
  if (canPage(w, "suppliers")) nav.push({ href: "/suppliers", label: "Suppliers", icon: "suppliers", group: "accounts", about: "Contacts and prices" });
  if (canPage(w, "reports")) nav.push({ href: "/reports", label: "History & Reports", icon: "reports", about: "Totals and history" });
  if (canPage(w, "ai")) nav.push({ href: "/agents", label: AGENT_NAME, icon: "ai", about: "Your AI agent: ask about anything" });
  if (canPage(w, "settings")) nav.push({ href: "/settings", label: "Settings", icon: "settings", group: "admin", about: "Sites, rules and email" });
  if (w.isAdmin) nav.push({ href: "/users", label: "Users", icon: "users", group: "admin", about: "Who can sign in" });
  if (canPage(w, "outbox")) nav.push({ href: "/outbox", label: "Outbox", icon: "outbox", group: "admin", about: "Emails sent" });
  return nav;
});
