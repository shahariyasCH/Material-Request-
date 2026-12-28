import { redirect } from "next/navigation";
import { createUserAction, deleteUserAction, setPasswordAction, setUserActiveAction, setUserAdminAction, setUserPagesAction, setUserPhoneAction, setUserTitleAction } from "@/app/actions";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { userFootprint } from "@/lib/mr";
import { PAGES, ROLES } from "@/lib/shared";
import { Flash, PageHead } from "@/components/ui";

export default async function UsersPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!ctx.who.isAdmin) redirect("/requests");
  const sp = await searchParams;
  const users = await all<any>("SELECT * FROM users WHERE deleted_at IS NULL ORDER BY active DESC, name");
  const roles = await all<any>("SELECT r.user_id, r.role, c.name company FROM mr_roles r JOIN companies c ON c.id=r.company_id");
  const pageRows = await all<any>("SELECT user_id, page FROM user_pages");
  const pagesOf = (id: number) => pageRows.filter((p) => p.user_id === id).map((p) => p.page as string);
  // Page access: tick boxes per user. Owner/Admin always opens every page.
  const pagesForm = (u: any) => u.is_admin ? (
    <p className="text-xs text-slate-500">Owner/Admin: every page, including Users.</p>
  ) : (
    <form action={setUserPagesAction} className="space-y-2">
      <input type="hidden" name="id" value={u.id} />
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:gap-x-6 sm:gap-y-2">
        <label className="flex items-center gap-2 text-sm text-slate-400" title="Everyone sees the requests they raised. Tick Raise requests to let them make new ones.">
          <input type="checkbox" checked disabled className="size-4" /> My Requests
        </label>
        {Object.entries(PAGES).map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" name="pages" value={key} defaultChecked={pagesOf(u.id).includes(key)} className="size-4" aria-label={`${label} for ${u.name}`} /> {label}
          </label>
        ))}
      </div>
      <button className="btn btn-sm" type="submit" aria-label={`Save access for ${u.name}`}>Save access</button>
    </form>
  );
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
  const titleForm = (u: any) => (
    <form action={setUserTitleAction} className="mt-1 flex max-w-sm items-center gap-1.5">
      <input type="hidden" name="id" value={u.id} />
      <input name="job_title" defaultValue={u.job_title || ""} maxLength={80} placeholder="Position, e.g. Site Engineer" className="input h-8 w-full text-xs font-normal" aria-label={`Position of ${u.name}`} />
      <button className="btn btn-sm" type="submit" aria-label={`Save position of ${u.name}`}>Save</button>
    </form>
  );
  const waLink = (p: string) => `https://wa.me/${p.replace(/\D/g, "")}`;
  const phoneForm = (u: any) => (
    <form action={setUserPhoneAction} className="mt-1 flex max-w-sm flex-wrap items-center gap-1.5">
      <input type="hidden" name="id" value={u.id} />
      <input name="phone" type="tel" inputMode="tel" defaultValue={u.phone || ""} maxLength={20} placeholder="e.g. +971 50 123 4567" className="input h-8 min-w-0 flex-1 text-xs font-normal" aria-label={`Phone number of ${u.name}`} />
      <label className="flex h-8 items-center gap-1.5 text-xs text-slate-700">
        <input type="checkbox" name="phone_whatsapp" value="1" defaultChecked={!!u.phone_whatsapp} className="size-4" aria-label={`${u.name}'s number is on WhatsApp`} /> WhatsApp
      </label>
      <button className="btn btn-sm" type="submit" aria-label={`Save phone of ${u.name}`}>Save</button>
    </form>
  );
  const pwForm = (u: any) => (
    <form action={setPasswordAction} className="flex items-center gap-1.5">
      <input type="hidden" name="id" value={u.id} />
      <input name="password" type="password" minLength={6} placeholder="New password" autoComplete="new-password" className="input w-full md:w-36" aria-label={`New password for ${u.name}`} required />
      <button className="btn" type="submit">Set</button>
    </form>
  );
  const adminForm = (u: any) => u.id !== ctx.who.id && !!u.active && (
    <form action={setUserAdminAction}
      data-confirm={u.is_admin ? `Remove Owner/Admin from ${u.name}? They will see only the pages ticked for them.` : `Make ${u.name} Owner/Admin? They will open every page, including Users and Settings, in every company.`}
      data-confirm-title={u.is_admin ? "Remove Owner/Admin" : "Make Owner/Admin"} data-confirm-ok={u.is_admin ? "Remove" : "Make Owner/Admin"}>
      <input type="hidden" name="id" value={u.id} /><input type="hidden" name="admin" value={u.is_admin ? "0" : "1"} />
      <button className="btn" type="submit" aria-label={`${u.is_admin ? "Remove Owner/Admin" : "Make Owner/Admin"}: ${u.name}`}>{u.is_admin ? "Remove Owner/Admin" : "Make Owner/Admin"}</button>
    </form>
  );
  const activeForm = (u: any) => u.id !== ctx.who.id && (
    <form action={setUserActiveAction} {...(u.active ? { "data-confirm": `Deactivate ${u.name}? They are signed out and can no longer sign in.`, "data-confirm-title": "Deactivate user", "data-confirm-ok": "Deactivate", "data-confirm-tone": "danger" } : {})}>
      <input type="hidden" name="id" value={u.id} /><input type="hidden" name="active" value={u.active ? "0" : "1"} />
      <button className="btn" type="submit">{u.active ? "Deactivate" : "Activate"}</button>
    </form>
  );
  const deleteForm = async (u: any) => {
    if (u.id === ctx.who.id) return null;
    const f = await userFootprint(u.id);
    const message = [
      `${u.name} (${u.email}) loses their sign-in, roles and page access. This cannot be undone.`,
      f.hasRecords ? "Their old requests, orders and history stay, still showing their name." : "They have no saved work, so nothing of them is kept.",
      f.open ? `${f.open} of their requests ${f.open === 1 ? "is" : "are"} not closed yet. Managers can still finish ${f.open === 1 ? "it" : "them"}.` : "",
      f.onlyOne.length ? `Nobody else is: ${f.onlyOne.join(", ")}. Give that role to someone else first, or that work may stop.` : "",
    ].filter(Boolean).join("\n\n");
    return (
      <form action={deleteUserAction} data-confirm={message} data-confirm-title={`Delete ${u.name} permanently?`} data-confirm-ok="Delete permanently" data-confirm-tone="danger">
        <input type="hidden" name="id" value={u.id} />
        <button className="btn btn-danger-ghost" type="submit" aria-label={`Delete permanently: ${u.name}`}>Delete permanently</button>
      </form>
    );
  };
  return (
    <div className="space-y-6">
      <PageHead title="Users" sub="Who can sign in, their phone, and which pages they see." />
      <Flash sp={sp} />
      {/* One card per user at every width: name and position | roles | page access, then account actions underneath. Nothing scrolls sideways. */}
      <ul className="space-y-3">
        {await Promise.all(users.map(async (u) => (
          <li key={u.id} className={`card p-0 ${u.active ? "" : "opacity-50"}`}>
            <div className="grid grid-cols-1 gap-x-6 gap-y-4 p-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.2fr)]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-slate-900">
                  {u.name}
                  {u.is_admin ? <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-600">Owner/Admin</span> : null}
                  {!u.active ? <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">Inactive</span> : null}
                </div>
                <div className="truncate text-sm text-slate-500">{u.email}</div>
                <div className="mt-3 text-xs font-medium text-slate-700">Position</div>
                {titleForm(u)}
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-medium text-slate-700">
                  Phone
                  {u.phone
                    ? u.phone_whatsapp ? <a href={waLink(u.phone)} target="_blank" rel="noopener noreferrer" className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100">WhatsApp</a> : null
                    : <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800 ring-1 ring-amber-200">Missing</span>}
                </div>
                {phoneForm(u)}
              </div>
              <div className="min-w-0">
                <div className="mb-1.5 text-xs font-medium text-slate-700">Roles</div>
                <div className="text-xs leading-5 text-slate-600">{rolesOf(u.id)}</div>
              </div>
              <div className="min-w-0 md:col-span-2 xl:col-span-1">
                <div className="mb-1.5 text-xs font-medium text-slate-700">Page access</div>
                {pagesForm(u)}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-900/5 bg-slate-50/60 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-slate-700">Reset password</span>
                {pwForm(u)}
              </div>
              <div className="flex flex-wrap items-center gap-2">{adminForm(u)}{activeForm(u)}{await deleteForm(u)}</div>
            </div>
          </li>
        )))}
      </ul>
      <section className="card">
        <h2 className="card-title">Add user</h2>
        <form action={createUserAction} autoComplete="off" className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><label className="label" htmlFor="u_name">Name</label><input id="u_name" name="name" autoComplete="off" className="input" required /></div>
          <div><label className="label" htmlFor="u_email">Email</label><input id="u_email" name="email" type="email" autoComplete="off" className="input" required /></div>
          <div><label className="label" htmlFor="u_title">Position</label><input id="u_title" name="job_title" maxLength={80} placeholder="e.g. Site Engineer" autoComplete="off" className="input" /></div>
          <div><label className="label" htmlFor="u_phone">Phone number</label><input id="u_phone" name="phone" type="tel" inputMode="tel" maxLength={20} placeholder="+971 50 123 4567" autoComplete="off" className="input" required /></div>
          <div><label className="label" htmlFor="u_pw">Password</label><input id="u_pw" name="password" type="password" minLength={6} autoComplete="new-password" className="input" required /></div>
          <label className="flex h-9 items-center gap-2 text-sm whitespace-nowrap text-slate-700"><input type="checkbox" name="phone_whatsapp" value="1" defaultChecked className="size-4 rounded border-slate-300" /> Phone is on WhatsApp</label>
          <label className="flex h-9 items-center gap-2 text-sm whitespace-nowrap text-slate-700"><input type="checkbox" name="is_admin" value="1" className="size-4 rounded border-slate-300" /> Owner/Admin</label>
          <button className="btn btn-primary" type="submit">Add user</button>
          <fieldset className="sm:col-span-2 lg:col-span-4">
            <legend className="label">Page access (ignored for Owner/Admin)</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <label className="flex items-center gap-2 text-sm text-slate-400"><input type="checkbox" checked disabled className="size-4" /> My Requests</label>
              {Object.entries(PAGES).map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" name="pages" value={key} className="size-4" /> {label}</label>
              ))}
            </div>
          </fieldset>
        </form>
      </section>
    </div>
  );
}
