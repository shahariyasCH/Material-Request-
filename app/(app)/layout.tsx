import { requireCtx } from "@/lib/auth";
import { canRaise } from "@/lib/queries";
import { ROLES } from "@/lib/shared";
import AppShell from "@/components/AppShell";
import { buildNav } from "@/lib/nav";
import { liveVersion } from "@/lib/live";
import LiveUpdates from "@/components/LiveUpdates";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const w = ctx.who;
  const nav = await buildNav(ctx);
  const roles = [...new Set(w.roles.map((r) => ROLES[r.role]))].join(", ") || (w.isAdmin ? "Owner/Admin" : "Requester");

  return (
    <AppShell nav={nav} raise={canRaise(w)} companies={ctx.companies} cid={ctx.cid} user={{ name: w.name, email: w.email, roles, admin: w.isAdmin }}>
      {children}
      <LiveUpdates version={await liveVersion(ctx.cid)} />
    </AppShell>
  );
}
