# Material Requests (Next.js + SQLite)

The saifsys Construction "Material Requests" module, rebuilt as a standalone Next.js app with a SQLite database.
It covers the whole flow from the brief: MRF → approval (in app or one-click email) → stock check → LPO → purchase
approval → send → receive (GRN) → issue → tool returns → close, with a stock ledger per store, history of every
change, reports, CSV export, weekly report and overdue-tool emails. Everything is per company.

## Run it

Needs Node.js 22.13 or newer (uses the built-in `node:sqlite`; tested on Node 26).

```bash
npm install
npm run build
npm start            # http://localhost:3000
# or, while developing:  npm run dev
```

The database is created and seeded on first start in `data/mr.db` (uploads in `data/uploads`, never served directly).

### Accounts (password for all: `test@1234`)

| Who | Email | Roles (in all 3 companies) |
| --- | --- | --- |
| Test | shahariyaschatheri10@gmail.com | Owner/Admin, Request approver, Settings access |
| Site Engineer (demo) | engineer@demo.local | none: a plain requester |
| Store Keeper (demo) | store@demo.local | Store / Yard keeper (all stores) |
| Coordinator (demo) | coordinator@demo.local | Coordinator |
| Purchase Approver (demo) | purchase@demo.local | Purchase approver |
| Accounts (demo) | accounts@demo.local | Accounts |

Nobody approves their own request, so to try the flow raise the request as the engineer and approve it as Test.
Remove or deactivate the demo users (Users page) before real use.

## Email

Set SMTP to send real email (copy `.env.example` to `.env.local`). With no `SMTP_HOST`, email is **off**: nothing is
sent, the page says so, and every message is still saved in **Outbox** (Owner/Admin and Settings access), where
the one-click Approve / Reject links can be opened and tested.

`MR_MAIL_TEST_TO` turns on test mode: subjects get `[TEST]` and a banner; people with a Material Requests role still
get their own copy, everyone else's goes to the test address. Do not set it on live.

One-click links open a short page that shows the request or LPO and acts as that approver after one press of
Approve / Reject (so mail scanners that open links cannot approve by themselves). A link works once,
expires after 7 days, and is replaced by any newer email for the same request or PO.

## Cron jobs (command line only)

```bash
npm run cron:weekly    # weekly report to each company's recipients. Fridays 8:00 Dubai = 0 4 * * 5 (UTC server)
npm run cron:overdue   # one alert per overdue tool.               Daily 8:00 Dubai  = 0 4 * * * (UTC server)
```

## Tests

```bash
npm run test:flow   # the rules layer: whole flow + every refusal from the brief, on a throwaway DB (42 checks)
npm run test:ui     # real browser (installed Chrome/Edge) through the UI as each person (20 checks)
npm test            # both, with a production build in between
```

## Where things are

- `lib/mr.ts`: every rule (the equivalent of `mr_helpers.php`). Pages and actions only call it.
- `lib/queries.ts`: roles and permission checks, request status from its lines, stock balance / free stock.
- `lib/db.ts`: schema (safe to run again) and seed. `lib/notify.ts`, `lib/mail.ts`: emails, Outbox, one-click links.
- `lib/lpo.ts`: the LPO 021 layout (print page and PO emails). `lib/report.ts`: reports and cron jobs.
- `app/actions.ts`: server actions. `app/(app)/…`: pages. `app/print/…`: MRF and LPO print. `app/email/…`: link pages.
- `components/ConfirmDialog.tsx`: the in-app confirm dialog (`data-confirm`, `-title`, `-ok`, `-tone`, `-reason`).

Times are Dubai time (UTC+4), worked out in code, so the server time zone does not matter.
