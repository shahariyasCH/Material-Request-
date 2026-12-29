// Pure constants and helpers, safe to import anywhere (server, client, emails).

/** The name of the app's AI agent: it checks stock, closes finished requests, helps Accounts and answers questions. */
export const AGENT_NAME = "Madhralwadhi";
/** The agent doing one job, as shown in histories and emails: "Madhralwadhi (stock check)". */
export const agentAs = (job: string) => `${AGENT_NAME} (${job})`;

export const UNITS = ["pcs", "bag", "roll", "ton", "kg", "m", "m²", "m³", "ltr", "set", "box", "pail", "bucket", "yard", "wheelbarrow", "drum", "sheet", "length", "pair", "lot"];

// The flow: submitted → stock check → (in stock: ready to issue) or (low stock: ONE approval to buy) → LPO emailed to the
// supplier and Accounts → proforma invoice → Accounts pays → delivered → issue to site (optional) → closed.
// Status keys stay the same as before so older records keep working; only their meaning and order changed.
export const LINE_STATUS: Record<string, string> = {
  draft: "Draft",
  approved_stock_check: "Waiting for stock check",
  pending_approval: "Low stock – waiting approval to buy",
  rejected: "Rejected",
  in_stock: "In Stock – ready to issue",
  to_buy: "Ready to buy",
  po_raised: "LPO raised",
  partially_delivered: "Partially Delivered",
  delivered: "Delivered – in store",
  issued: "Issued",
  tools_out: "Tools Out",
  returned: "Returned",
  kept_in_store: "Kept in store (not issued)",
  cancelled: "Cancelled",
};

export const REQUEST_STATUS: Record<string, string> = {
  ...LINE_STATUS,
  ready_to_close: "Issued – ready to close",
  closed: "Closed",
};

/** What a request asks for. Each line says for itself whether it is a tool (is_tool): tools go out on loan, materials are used up. */
export const REQUEST_TYPE: Record<string, string> = { material: "Material", tool: "Tool/Equipment", mixed: "Material + Tools" };

export const PO_STATUS: Record<string, string> = {
  draft: "Draft",
  pending_approval: "Waiting for purchase approval",
  rejected: "Purchase rejected",
  approved: "Ready – email to supplier",
  sent: "Sent to Supplier",
  confirmed: "Confirmed",
  partially_delivered: "Partially Delivered",
  fully_delivered: "Fully Delivered",
  closed: "Closed",
  cancelled: "Cancelled",
};

export const ROLES: Record<string, string> = {
  request_approver: "Request approver",
  purchase_approver: "Purchase approver",
  coordinator: "Coordinator",
  store_keeper: "Store / Yard keeper",
  accounts: "Accounts",
  settings: "Settings access",
  reports: "History & Reports access",
};

/** Pages a user can be given on the Users page. "My Requests" is always there; Users is for Owner/Admin only. */
export const PAGES: Record<string, string> = {
  new_request: "Raise requests",
  approvals: "Approval Queue",
  pos: "Purchase Orders",
  accounts: "Accounts",
  receiving: "Receiving",
  issue: "Issue to Site and Tools",
  suppliers: "Suppliers",
  stock: "Stock",
  reports: "History & Reports",
  settings: "Settings",
  outbox: "Outbox",
  // Ask AI and the agents dashboard: reads every request, LPO, stock and supplier record of the company (and their PDFs).
  ai: AGENT_NAME,
};
/** Pages a role needs to do its work: ticked automatically when the role is given (Owner/Admin can untick). */
export const ROLE_PAGES: Record<string, string[]> = {
  request_approver: ["approvals", "pos", "suppliers", "stock", "reports"],
  purchase_approver: ["approvals", "pos", "suppliers"],
  coordinator: ["pos", "receiving", "issue", "suppliers", "stock", "reports"],
  // Strict: a store keeper gets only the store work, Accounts only the payments. Owner/Admin sees everything.
  store_keeper: ["receiving", "issue", "stock"],
  accounts: ["accounts"],
  settings: ["settings", "outbox", "suppliers"],
  reports: ["reports", "pos", "suppliers"],
};

export function statusTone(s: string): string {
  if (["rejected", "cancelled"].includes(s)) return "bg-red-50 text-red-700 ring-red-200";
  if (["closed", "issued", "returned", "kept_in_store", "fully_delivered", "ready_to_close"].includes(s)) return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  if (["pending_approval", "draft"].includes(s)) return "bg-amber-50 text-amber-800 ring-amber-200";
  if (["tools_out"].includes(s)) return "bg-violet-50 text-violet-700 ring-violet-200";
  return "bg-sky-50 text-sky-700 ring-sky-200";
}

export function money(n: number | null | undefined): string {
  return Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function qtyFmt(n: number | null | undefined): string {
  const v = Number(n || 0);
  return Number.isInteger(v) ? String(v) : v.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function under1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
    n %= 100;
  }
  if (n >= 20) {
    parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : ""));
  } else if (n > 0) parts.push(ONES[n]);
  return parts.join(" ");
}

function intWords(n: number): string {
  if (n === 0) return "Zero";
  const scales: [number, string][] = [[1e9, "Billion"], [1e6, "Million"], [1e3, "Thousand"]];
  const out: string[] = [];
  for (const [v, name] of scales) {
    if (n >= v) {
      out.push(`${under1000(Math.floor(n / v))} ${name}`);
      n %= v;
    }
  }
  if (n > 0) out.push(under1000(n));
  return out.join(" ");
}

/** "Three Thousand Forty Five dirhams only" (fils added when present). */
export function amountInWords(amount: number): string {
  const total = Math.round(amount * 100);
  const dirhams = Math.floor(total / 100);
  const fils = total % 100;
  let s = `${intWords(dirhams)} dirhams`;
  if (fils) s += ` and ${intWords(fils)} fils`;
  return `${s} only`;
}
