import { redirect } from "next/navigation";
import { createUserAction, setPasswordAction, setUserActiveAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { ROLES } from "@/lib/shared";
import { Flash, PageHead } from "@/components/ui";

export default async function UsersPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!ctx.who.isAdmin) redirect("/requests");
  const sp = await searchParams;
  const users = all<any>("SELECT * FROM users ORDER BY active DESC, name");
  const roles = all<any>("SELECT r.user_id, r.role, c.name company FROM mr_roles r JOIN companies c ON c.id=r.company_id");
  const rolesOf = (id: number) => {
    const mine = roles.filter((r) => r.user_id === id);
    if (!mine.length) return "Requester";
    const byRole = new Map<string, string[]>();
    for (const r of mine) byRole.set(r.role, [...(byRole.get(r.role) ?? []), r.company]);
    return (
      <ul className="space-y-0.5">
        {[...byRole].map(([role, cos]) => (
          <li key={role}><span className="font-medium text-slate-700">{ROLES[role as keyof typeof ROLES] ?? role}</span>: {cos.join(", ")}</li>
        ))}
      </ul>
    );
  };
  const pwForm = (u: any) => (
    <form action={setPasswordAction} className="flex items-center gap-1.5">
      <input type="hidden" name="id" value={u.id} />
      <input name="password" type="password" minLength={6} placeholder="New password" autoComplete="new-password" className="input w-full md:w-36" aria-label={`New password for ${u.name}`} required />
      <button className="btn" type="submit">Set</button>
    </form>
  );
  const activeForm = (u: any) => u.id !== ctx.who.id && (
    <form action={setUserActiveAction} {...(u.active ? { "data-confirm": `Deactivate ${u.name}? They are signed out and can no longer sign in.`, "data-confirm-title": "Deactivate user", "data-confirm-ok": "Deactivate", "data-confirm-tone": "danger" } : {})}>
      <input type="hidden" name="id" value={u.id} /><input type="hidden" name="active" value={u.active ? "0" : "1"} />
      <button className="btn" type="submit">{u.active ? "Deactivate" : "Activate"}</button>
    </form>
  );
  return (
    <div className="space-y-6">
      <PageHead title="Users" sub="Everyone with the Construction module can raise requests. Give roles per company in Settings." />
      <Flash sp={sp} />
      {/* phone: one card per user */}
      <ul className="space-y-3 md:hidden">
        {users.map((u) => (
          <li key={u.id} className={`card space-y-3 ${u.active ? "" : "opacity-50"}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-slate-900">{u.name}{u.is_admin ? <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-600">Owner/Admin</span> : null}</div>
                <div className="truncate text-sm text-slate-500">{u.email}</div>
              </div>
              {activeForm(u)}
            </div>
            <div className="text-xs leading-5 text-slate-600">{rolesOf(u.id)}</div>
            {pwForm(u)}
          </li>
        ))}
      </ul>
      <section className="card-flush hidden overflow-x-auto md:block">
        <table className="tbl [&_td]:align-middle">
          <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Reset password</th><th><span className="sr-only">Access</span></th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.active ? "" : "opacity-50"}>
                <td className="font-medium text-slate-900">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">{u.name}{u.is_admin ? <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-600">Owner/Admin</span> : null}</div>
                </td>
                <td className="whitespace-nowrap">{u.email}</td>
                <td className="min-w-64 max-w-md text-xs leading-5 text-slate-600">{rolesOf(u.id)}</td>
                <td>{pwForm(u)}</td>
                <td className="text-right">{activeForm(u)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card">
        <h2 className="card-title">Add user</h2>
        <form action={createUserAction} autoComplete="off" className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto_auto]">
          <div><label className="label" htmlFor="u_name">Name</label><input id="u_name" name="name" autoComplete="off" className="input" required /></div>
          <div><label className="label" htmlFor="u_email">Email</label><input id="u_email" name="email" type="email" autoComplete="off" className="input" required /></div>
          <div><label className="label" htmlFor="u_pw">Password</label><input id="u_pw" name="password" type="password" minLength={6} autoComplete="new-password" className="input" required /></div>
          <label className="flex h-9 items-center gap-2 text-sm whitespace-nowrap text-slate-700"><input type="checkbox" name="is_admin" value="1" className="size-4 rounded border-slate-300" /> Owner/Admin</label>
          <button className="btn btn-primary" type="submit">Add user</button>
        </form>
      </section>
    </div>
  );
}
