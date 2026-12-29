import { redirect } from "next/navigation";
import { addFloorAction, addRoleAction, addZoneAction, moveFloorAction, removeFloorAction, emailReportAction, removeRoleAction, removeZoneAction, runAutomationAction, saveEmailSettingsAction, saveSettingsAction, saveSiteAction, saveWaSettingsAction, testEmailAction, testWhatsAppAction } from "@/app/actions";
import { AUTO_SETTINGS, autoSetting, automationOn, lastAutomationRun } from "@/lib/automation";
import { AGENTS, agentOn } from "@/lib/agents";
import { fmtDateTime } from "@/lib/time";
import { APP_URL, emailOffReason, emailSettings, smtpReady } from "@/lib/mail";
import { WA_PHONE_ID, WINDOW_MS, listenerReady, waLog, waOffReason, waReady, waSettings } from "@/lib/whatsapp";
import { requireCtx } from "@/lib/auth";
import { all } from "@/lib/db";
import { imageData } from "@/lib/lpo";
import { canSettings, sites, canPage, NO_PAGE } from "@/lib/queries";
import { ROLES } from "@/lib/shared";
import { floorsBySite } from "@/lib/floors";
import { Flash, PageHead } from "@/components/ui";
import Tabs from "@/components/Tabs";
import Toggle from "@/components/Toggle";
import { InstallBanner } from "@/components/InstallApp";
import { CheckCircle2, CircleAlert, Mail, Send, X } from "lucide-react";

function RoleCard({ role, help, rows, users, stores }: { role: string; help: string; rows: any[]; users: any[]; stores?: any[] }) {
  const mine = rows.filter((r) => r.role === role);
  return (
    <div className="flex flex-col rounded-xl bg-white p-4 ring-1 ring-slate-900/8">
      <div className="flex items-center justify-between"><div className="text-sm font-semibold text-slate-900">{ROLES[role]}</div><span className="rounded-full bg-slate-100 px-2 text-xs font-medium tabular-nums text-slate-600">{mine.length}</span></div>
      <p className="mb-3 mt-0.5 text-xs text-slate-500">{help}</p>
      <ul className="mb-3 flex-1 space-y-1.5">
        {!mine.length && <li className="text-sm text-slate-400">Nobody yet</li>}
        {mine.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0"><span className="font-medium text-slate-800">{r.name}</span> <span className="text-xs text-slate-500">{r.email}</span>{role === "store_keeper" && <span className="ml-1 rounded bg-slate-100 px-1.5 text-xs">{r.store_name || "All stores"}</span>}</span>
            <form action={removeRoleAction} data-confirm={`Remove ${ROLES[role]} from ${r.name}?`} data-confirm-title="Remove role" data-confirm-ok="Remove" data-confirm-tone="danger">
              <input type="hidden" name="id" value={r.id} /><button className="btn btn-sm btn-ghost" type="submit" aria-label={`Remove ${r.name}`}><X className="size-4" aria-hidden /></button>
            </form>
          </li>
        ))}
      </ul>
      <form action={addRoleAction} className="flex flex-wrap gap-2">
        <input type="hidden" name="role" value={role} />
        <select name="user_id" className="input w-full min-w-0" required aria-label={`Person to add as ${ROLES[role]}`}>
          <option value="">Add a person…</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
        </select>
        {stores && (
          <select name="site_id" className="input min-w-0 flex-1" aria-label="Store">
            <option value="">All stores</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.store_name}</option>)}
          </select>
        )}
        <button className="btn btn-sm" type="submit">Add</button>
      </form>
    </div>
  );
}

/** System-wide email settings (app_email_settings): master switch, sender name, server status, test. */
async function EmailTab() {
  const es = await emailSettings();
  const off = await emailOffReason();
  const box = process.env.SMTP_FROM || process.env.SMTP_USER || "";
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section className="card">
        <h2 className="card-title">Email for all companies</h2>
        <p className="card-sub">If email is off, every step still saves. The on-screen message then says the email was not sent, and it is kept in the Outbox.</p>
        <form action={saveEmailSettingsAction} className="space-y-4">
          <Toggle name="enabled" defaultChecked={es.enabled} label="Send emails" hint="Master switch for every Procurement email." />
          <div>
            <label className="label" htmlFor="from_name">Sender name</label>
            <input id="from_name" name="from_name" defaultValue={es.from_name} className="input" required maxLength={80} />
            <p className="hint">Emails show the person who did the step: “Sruthy Suresh via {es.from_name}”. Replies go to that person’s own email.</p>
          </div>
          <button className="btn btn-primary" type="submit">Save email settings</button>
        </form>
      </section>
      <section className="card">
        <h2 className="card-title">Status</h2>
        <div className={`mb-4 flex items-start gap-2 rounded-lg p-3 text-sm ${off ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900"}`}>
          {off ? <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />}
          <span>{off ? <>Email is <b>off</b>: {off}.</> : <>Email is <b>on</b>. Sending from {box}.</>}</span>
        </div>
        <dl className="mb-4 space-y-2 text-sm">
          <div className="flex justify-between gap-3"><dt className="text-slate-500">Mail server</dt><dd className="text-right">{smtpReady() ? `${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587}` : "Not set up"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-500">Company mailbox</dt><dd className="truncate text-right">{box || "—"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-500">Test mode</dt><dd className="text-right">{process.env.MR_MAIL_TEST_TO ? `On → ${process.env.MR_MAIL_TEST_TO}` : "Off"}</dd></div>
        </dl>
        {!smtpReady() && <p className="mb-4 text-xs text-slate-500">The mail server and its password are set in <span className="kbd">.env.local</span> on the server (SMTP_HOST, SMTP_USER, SMTP_PASS), then the app is restarted.</p>}
        <form action={testEmailAction}><input type="hidden" name="back" value="/settings" /><button className="btn" type="submit"><Send className="size-4" aria-hidden />Send test email to me</button></form>
      </section>
    </div>
  );
}

/** Settings → WhatsApp: on/off, the reply listener, a test message and the latest messages. Free messages, no templates. */
async function WhatsAppTab() {
  const st = await waSettings();
  const off = await waOffReason();
  const log = await waLog(25);
  const withPhone = Number((await all<any>("SELECT COUNT(*) n FROM users WHERE active=1 AND phone_whatsapp=1 AND phone IS NOT NULL"))[0]?.n || 0);
  const open = Number((await all<any>("SELECT COUNT(*) n FROM mr_wa_contacts WHERE last_in_ms > ?", Date.now() - WINDOW_MS))[0]?.n || 0);
  const hook = `${APP_URL}/api/whatsapp/webhook`;
  const label: Record<string, [string, string]> = {
    sent: ["Sent", "bg-emerald-50 text-emerald-700"], delivered: ["Delivered", "bg-emerald-50 text-emerald-700"], read: ["Read", "bg-emerald-100 text-emerald-800"],
    failed: ["Failed", "bg-rose-50 text-rose-700"], waiting: ["Waiting for hi", "bg-amber-50 text-amber-800"], off: ["Not sent (off)", "bg-slate-100 text-slate-600"],
    received: ["Received", "bg-indigo-50 text-indigo-700"], queued: ["Sending", "bg-slate-100 text-slate-600"],
  };
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section className="card space-y-4">
        <div>
          <h2 className="card-title">WhatsApp (free messages)</h2>
          <p className="card-sub">Every email the app sends to a person also goes to their WhatsApp, with buttons: <b>Approve</b> and <b>Reject</b> on approvals (they decide straight away),
            <b> Open</b> on everything else. Only people whose phone has the <b>WhatsApp</b> tick on the Users page get it ({withPhone} now).</p>
        </div>
        <div className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-amber-600/15">
          <b>WhatsApp's 24-hour rule:</b> free messages only reach someone who wrote to the business number in the last 24 hours.
          Ask everyone to send <b>hi</b> to the number each morning: they get everything waiting for them, with buttons, and messages reach them all day.
          A message to someone whose 24 hours ran out shows as “Waiting for hi” below; they see it when they send hi. ({open} {open === 1 ? "person has" : "people have"} the 24 hours open now.)
        </div>
        <form action={saveWaSettingsAction} className="space-y-4">
          <Toggle name="enabled" defaultChecked={st.enabled} label="Send WhatsApp messages" hint="Master switch. Emails go out either way." />
          <button className="btn btn-primary" type="submit">Save</button>
        </form>
        <details className="rounded-xl bg-slate-50 p-4 text-sm ring-1 ring-slate-900/5" open={!listenerReady()}>
          <summary className="cursor-pointer font-semibold text-slate-900">Set up the reply listener (once)</summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-slate-700">
            <li>In hPanel → Websites → this site → Node.js → Environment variables, add:
              <ul className="mt-1 list-disc space-y-1 pl-5">
                <li><span className="kbd">WHATSAPP_TOKEN</span> (to send; the number +971 56 508 2783 is built in)</li>
                <li><span className="kbd">WHATSAPP_VERIFY_TOKEN</span>: any long word you make up, for example <span className="kbd">mr-listen-2027</span></li>
                <li><span className="kbd">WHATSAPP_APP_SECRET</span>: from developers.facebook.com → your app → App settings → Basic → App secret</li>
              </ul>Then restart the app.</li>
            <li>In developers.facebook.com → your app → WhatsApp → Configuration → Webhook → Edit:
              Callback URL <code className="kbd break-all">{hook}</code>, Verify token = the same word as WHATSAPP_VERIFY_TOKEN → Verify and save.</li>
            <li>Under Webhook fields, press <b>Subscribe</b> next to <b>messages</b>.</li>
            <li>Send <b>hi</b> from your phone to the business number. The app answers with what is waiting for you.</li>
          </ol>
        </details>
      </section>
      <section className="card space-y-4">
        <h2 className="card-title">Status</h2>
        <div className={`flex items-start gap-2 rounded-lg p-3 text-sm ${off ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900"}`}>
          {off ? <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />}
          <span>{off ? <>WhatsApp is <b>off</b>: {off}.</> : <>WhatsApp is <b>on</b>.{listenerReady() ? " The reply listener is set up." : " The reply listener is not set up yet, so buttons and hi do not work."}</>}</span>
        </div>
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-3"><dt className="text-slate-500">Access token</dt><dd>{process.env.WHATSAPP_TOKEN ? "Set (hidden)" : "Not set"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-500">Phone number ID</dt><dd>{WA_PHONE_ID()}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-500">Verify token</dt><dd>{process.env.WHATSAPP_VERIFY_TOKEN ? "Set (hidden)" : "Not set"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-slate-500">App secret</dt><dd>{process.env.WHATSAPP_APP_SECRET ? "Set (hidden)" : "Not set"}</dd></div>
        </dl>
        <form action={testWhatsAppAction}><button className="btn" type="submit" disabled={!waReady()}><Send className="size-4" aria-hidden />Send test WhatsApp to me</button></form>
        <div>
          <h3 className="mb-2 text-sm font-semibold text-slate-900">Latest messages</h3>
          {log.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {log.map((m) => {
                const [txt, cls] = label[m.status] || [m.status, "bg-slate-100 text-slate-600"];
                return (
                  <li key={m.id} className="py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-slate-900">{m.kind === "in" ? "From " : "To "}{m.user_name || `+${m.to_phone}`}</span>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>{txt}</span>
                    </div>
                    <div className="truncate text-slate-600">{m.subject}</div>
                    <div className="text-xs text-slate-400">{fmtDateTime(m.created_at)} · {m.kind}{m.error && ["failed", "waiting"].includes(m.status) ? <> · <span className={m.status === "failed" ? "text-rose-700" : "text-amber-800"}>{m.error}</span></> : null}</div>
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-slate-500">No WhatsApp messages yet.</p>}
        </div>
      </section>
    </div>
  );
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "settings")) redirect(NO_PAGE);
  const sp = await searchParams;
  const st = ctx.settings;
  const lastRun = await lastAutomationRun();
  const users = await all<any>("SELECT id, name, email FROM users WHERE active=1 ORDER BY name");
  const rows = await all<any>(
    `SELECT r.*, u.name, u.email, s.store_name FROM mr_roles r JOIN users u ON u.id=r.user_id LEFT JOIN mr_sites s ON s.id=r.site_id WHERE r.company_id=? ORDER BY u.name`, ctx.cid,
  );
  const siteList = await sites(ctx.cid, false);
  const floors = await floorsBySite(ctx.cid);
  const zones = await all<any>("SELECT z.* FROM mr_zones z JOIN mr_sites s ON s.id=z.site_id WHERE s.company_id=? ORDER BY z.name", ctx.cid);
  const images: [string, string][] = [["lpo_letterhead", "Letterhead banner"], ["lpo_signature", "Signature"], ["lpo_stamp", "Stamp"]];

  return (
    <div>
      <PageHead eyebrow={ctx.company.name} title="Settings" sub="Everything here is per company. Changes to rules, LPO print and roles are logged in history." />
      <Flash sp={sp} />
      <div className="mb-4 empty:hidden lg:hidden"><InstallBanner /></div>
      <Tabs id="settings" tabs={[
        { value: "access", label: "Access & roles", content: <>
      <section className="card">
        <h2 className="card-title">Approvals &amp; access</h2>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <RoleCard role="request_approver" help="Gets the request email, approves or rejects requests, sees every request and the Approval Queue, can raise and edit POs." rows={rows} users={users} />
          <RoleCard role="purchase_approver" help="Gets the PO email and approves or rejects purchases. If nobody has this role, request approvers decide purchases." rows={rows} users={users} />
          <RoleCard role="settings" help="Opens and changes these settings." rows={rows} users={users} />
          <RoleCard role="reports" help="Opens History & Reports, the CSV export and the emailed report; sees every request and PO, read only." rows={rows} users={users} />
        </div>
      </section>

      <section className="card">
        <h2 className="card-title">Other roles</h2>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <RoleCard role="store_keeper" help="Stock check, receive, issue and returns for one store or all stores." rows={rows} users={users} stores={siteList} />
          <RoleCard role="coordinator" help="Sees and routes every request, checks stock at any store, raises POs. Cannot approve purchases." rows={rows} users={users} />
          <RoleCard role="accounts" help="Sees POs and logs payments. Does not see requests." rows={rows} users={users} />
        </div>
      </section>

      </> },
        { value: "stores", label: "Stores & zones", content: <>
      <section className="card overflow-x-auto">
        <h2 className="card-title">Projects, buildings &amp; yards</h2>
        <table className="tbl tbl-stack">
          <thead><tr><th>Code</th><th>Name</th><th>Kind</th><th>Store name</th><th>Construction project ref</th><th>Active</th><th></th></tr></thead>
          <tbody>
            {[...siteList, null].map((s) => (
              <tr key={s?.id ?? "new"}>
                <td colSpan={7} className="p-0">
                  <form action={saveSiteAction} className="grid grid-cols-2 items-end gap-x-3 gap-y-3 py-3 lg:items-center lg:gap-2 lg:px-2.5 lg:py-2 lg:grid-cols-[90px_1fr_120px_1fr_1fr_70px_90px]">
                    {s && <input type="hidden" name="id" value={s.id} />}
                    <label><span className="label lg:hidden">Code</span><input name="code" defaultValue={s?.code || ""} placeholder="Code" className="input uppercase" required aria-label="Code" /></label>
                    <label className="max-lg:col-span-2"><span className="label lg:hidden">Name</span><input name="name" defaultValue={s?.name || ""} placeholder={s ? "" : "New project, building or yard"} className="input" required aria-label="Name" /></label>
                    <label><span className="label lg:hidden">Kind</span><select name="kind" defaultValue={s?.kind || "project"} className="input" aria-label="Kind"><option value="project">Project</option><option value="building">Building</option><option value="yard">Yard</option></select></label>
                    <label><span className="label lg:hidden">Store name</span><input name="store_name" defaultValue={s?.store_name || ""} placeholder="Store name" className="input" aria-label="Store name" /></label>
                    <label><span className="label lg:hidden">Construction project ref</span><input name="project_ref" defaultValue={s?.project_ref || ""} placeholder="optional" className="input" aria-label="Project reference" /></label>
                    <label className="flex items-center gap-1 text-sm"><input type="checkbox" name="active" value="1" defaultChecked={s ? !!s.active : true} /> Active</label>
                    <button className="btn btn-sm max-lg:order-last max-lg:col-span-2" type="submit">{s ? "Save" : "Add"}</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2 className="card-title">Floors</h2>
        <p className="mb-3 text-xs text-slate-500">When something leaves the store, the floor is asked, and Stock → Floors shows what each floor used. A site with no floors here is not asked. The top floor is on top.</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {siteList.filter((s) => s.active).map((s) => (
            <div key={s.id} className="rounded-xl bg-white p-4 ring-1 ring-slate-900/8">
              <div className="mb-2 font-medium">{s.name}</div>
              <ul className="mb-2 space-y-1">
                {[...(floors[s.id] || [])].reverse().map((f, i, all) => (
                  <li key={f.id} className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0 break-words">{f.name}</span>
                    <span className="flex shrink-0 gap-1">
                      {(["up", "down"] as const).map((dir) => (
                        <form key={dir} action={moveFloorAction}><input type="hidden" name="id" value={f.id} /><input type="hidden" name="dir" value={dir} /><button className="btn btn-sm" type="submit" disabled={dir === "up" ? i === 0 : i === all.length - 1} aria-label={`Move ${f.name} ${dir}`}>{dir === "up" ? "↑" : "↓"}</button></form>
                      ))}
                      <form action={removeFloorAction} data-confirm={`Remove “${f.name}” from ${s.name}? What already went there stays in the history.`} data-confirm-title="Remove floor" data-confirm-ok="Remove"><input type="hidden" name="id" value={f.id} /><button className="btn btn-sm" type="submit" aria-label={`Remove ${f.name}`}>×</button></form>
                    </span>
                  </li>
                ))}
              </ul>
              <form action={addFloorAction} className="flex gap-2">
                <input type="hidden" name="site_id" value={s.id} />
                <input name="name" className="input" placeholder="e.g. 4th floor" required maxLength={80} aria-label={`New floor for ${s.name}`} />
                <button className="btn btn-sm" type="submit">Add</button>
              </form>
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <h2 className="card-title">Delivery zones</h2>
        <p className="mb-3 text-xs text-slate-500">Gates, floors or zones per site, offered as delivery and placement locations.</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {siteList.filter((s) => s.active).map((s) => (
            <div key={s.id} className="rounded-xl bg-white p-4 ring-1 ring-slate-900/8">
              <div className="mb-2 font-medium">{s.name}</div>
              <ul className="mb-2 space-y-1">
                {zones.filter((z) => z.site_id === s.id).map((z) => (
                  <li key={z.id} className="flex items-center justify-between text-sm">{z.name}
                    <form action={removeZoneAction}><input type="hidden" name="id" value={z.id} /><button className="btn btn-sm" type="submit" aria-label={`Remove ${z.name}`}>×</button></form>
                  </li>
                ))}
              </ul>
              <form action={addZoneAction} className="flex gap-2">
                <input type="hidden" name="site_id" value={s.id} />
                <input name="name" className="input" placeholder="e.g. Gate 2, Level 3" required aria-label={`New zone for ${s.name}`} />
                <button className="btn btn-sm" type="submit">Add</button>
              </form>
            </div>
          ))}
        </div>
      </section>

      </> },
        { value: "rules", label: "Rules & report", content: <>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="card">
          <h2 className="card-title">Rules</h2>
          <form action={saveSettingsAction} className="space-y-3">
            <input type="hidden" name="rules_form" value="1" />
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label" htmlFor="stale_days">Days before a request counts as stale</label><input id="stale_days" name="stale_days" type="number" min="1" defaultValue={st.stale_days} className="input" /></div>
              <div><label className="label" htmlFor="vat_rate">Default PO VAT rate %</label><input id="vat_rate" name="vat_rate" type="number" step="any" defaultValue={st.vat_rate} className="input" /></div>
            </div>
            <div><label className="label" htmlFor="tool_approval_threshold">Tool/equipment limit (AED)</label>
              <input id="tool_approval_threshold" name="tool_approval_threshold" type="number" min="0" step="any" defaultValue={st.tool_approval_threshold || "0"} className="input max-w-48" />
              <p className="hint">A tool/equipment request worth this much or more is approved only by the purchase approver, like a not-in-stock purchase. 0 = off.</p></div>
            <Toggle name="allow_self_approve" defaultChecked={st.allow_self_approve === "1"} label="Allow approving your own requests" hint={<span className="text-amber-700">Testing only. Leave off on live.</span>} />
            <button className="btn btn-primary" type="submit">Save rules</button>
          </form>
        </section>
        <section className="card">
          <h2 className="card-title">Email boxes</h2>
          <form action={saveSettingsAction} className="space-y-3">
            <div><label className="label" htmlFor="new_request_cc">New requests also go to</label><input id="new_request_cc" name="new_request_cc" defaultValue={st.new_request_cc || ""} className="input" placeholder="name@company.com, other@company.com" />
              <p className="hint">An information copy of each new or amended request, without Approve / Reject buttons. Comma-separated.</p></div>
            <div><label className="label" htmlFor="accounts_emails">Accounts team emails</label><input id="accounts_emails" name="accounts_emails" defaultValue={st.accounts_emails || ""} className="input" placeholder="accounts@company.com" />
              <p className="hint">Get the copy of each LPO sent to a supplier and every proforma invoice to pay, together with the people who have the Accounts role. Comma-separated.</p></div>
            <div><label className="label" htmlFor="report_to">Weekly report goes to</label><input id="report_to" name="report_to" defaultValue={st.report_to} className="input" />
              <p className="hint">Comma-separated. Empty = the approvers and coordinators.</p></div>
            <button className="btn btn-primary" type="submit">Save</button>
          </form>
          <form action={emailReportAction} className="mt-3"><input type="hidden" name="back" value="/settings" /><button className="btn" type="submit"><Mail className="size-4" aria-hidden />Email report now</button></form>
        </section>
      </div>

      </> },
        { value: "auto", label: "Automatic reminders", content: <>
      <section className="card">
        <h2 className="card-title">Automatic reminders</h2>
        <p className="mb-4 text-sm text-slate-600">The app checks every 15 minutes and emails only between 07:00 and 21:00 Dubai time. Each reminder goes out once per step; the one about LPOs not sent yet goes out once a day until they are sent. Set a number to 0 to switch that reminder off.
          {lastRun ? <> Last check: <b>{fmtDateTime(lastRun)}</b>.</> : <> It has not run yet.</>}</p>
        <form action={saveSettingsAction} className="space-y-4">
          <input type="hidden" name="auto_form" value="1" />
          <Toggle name="auto_enabled" defaultChecked={await automationOn(ctx.cid)} label="Send automatic reminders for this company" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {await Promise.all(AUTO_SETTINGS.filter((a) => a.key !== "auto_unpaid_days").map(async (a) => (
              <div key={a.key}><label className="label" htmlFor={a.key}>{a.label}</label>
                <input id={a.key} name={a.key} type="number" min="0" step="1" defaultValue={await autoSetting(ctx.cid, a.key)} className="input max-w-32" /></div>
            )))}
          </div>
          <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
            <li>Approval: the approvers get a reminder with fresh buttons; later the purchase approvers and admins get an escalation.</li>
            <li>To buy: coordinators (or approvers) get a list of lines with no PO. Ready to close: the site&apos;s store keepers and coordinators.</li>
            <li>Expiry: uses the expiry dates typed on the GRN; store keepers and coordinators. Tools: the person who has it on the due date, then the coordinator, then the admins.</li>
            <li>The weekly report goes out on Fridays from 08:00.</li>
          </ul>
          <button className="btn btn-primary" type="submit">Save reminders</button>
        </form>
        <form action={runAutomationAction} className="mt-3"><button className="btn" type="submit"><Send className="size-4" aria-hidden />Run reminders now</button></form>
      </section>
      </> },
        { value: "agents", label: "Agents", content: <>
      <section className="card">
        <h2 className="card-title">Agents</h2>
        <p className="mb-4 text-sm text-slate-600">Six agents help the flow along. They follow the same rules as people, and each step they take is in the history under their name.
          Nothing is sent to a supplier, approved or paid without a person.</p>
        <form action={saveSettingsAction} className="space-y-3">
          <input type="hidden" name="agents_form" value="1" />
          <ol className="space-y-3">
            {await Promise.all(AGENTS.map(async (a, i) => (
              <li key={a.key}>
                {a.setting
                  ? <Toggle name={a.setting} defaultChecked={await agentOn(ctx.cid, a.key)} label={`${i + 1}. ${a.name}`} hint={<>{a.does} {a.how}</>} />
                  : <div className="rounded-lg bg-slate-50/70 p-4 ring-1 ring-slate-900/5"><div className="text-sm font-medium text-slate-900">{i + 1}. {a.name} <span className="ml-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Always on</span></div>
                      <div className="text-xs text-slate-500">{a.does} {a.how}</div></div>}
                {a.key === "accounts" && (
                  <div className="mt-2 pl-4"><label className="label" htmlFor="auto_unpaid_days">Remind Accounts of a proforma invoice still unpaid after (days, 0 = off)</label>
                    <input id="auto_unpaid_days" name="auto_unpaid_days" type="number" min="0" step="1" defaultValue={await autoSetting(ctx.cid, "auto_unpaid_days")} className="input max-w-32" /></div>
                )}
              </li>
            )))}
          </ol>
          <button className="btn btn-primary" type="submit">Save agents</button>
        </form>
      </section>
      </> },
        { value: "lpo", label: "LPO print", content: <>
      <section className="card">
        <h2 className="card-title">LPO print</h2>
        <form action={saveSettingsAction} encType="multipart/form-data" className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {images.map(([k, label]) => {
              const src = imageData(st[k]);
              return (
                <div key={k} className="rounded-xl bg-white p-4 ring-1 ring-slate-900/8">
                  <div className="label">{label} (JPEG, PNG or WebP)</div>
                  <div className="mb-2 flex h-24 items-center justify-center rounded bg-slate-50">
                    {src ? <img src={src} alt={label} className="max-h-24 max-w-full object-contain" /> : <span className="text-xs text-slate-400">None uploaded</span>}
                  </div>
                  <input type="file" name={k} accept="image/jpeg,image/png,image/webp" className="input" aria-label={`Upload ${label}`} />
                  {src && <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" name={`remove_${k}`} value="1" /> Remove</label>}
                </div>
              );
            })}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor="signer_title">Signer title</label><input id="signer_title" name="signer_title" defaultValue={st.signer_title} className="input" /></div>
            <div><label className="label" htmlFor="default_contact">Default contact person</label><input id="default_contact" name="default_contact" defaultValue={st.default_contact} className="input" /></div>
          </div>
          <button className="btn btn-primary" type="submit">Save LPO print settings</button>
        </form>
      </section>
      </> },
        ...(ctx.who.isAdmin ? [{ value: "email", label: "Email", content: <EmailTab /> }, { value: "whatsapp", label: "WhatsApp", content: <WhatsAppTab /> }] : []),
      ]} />
    </div>
  );
}
