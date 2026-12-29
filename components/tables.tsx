"use client";
import Link from "next/link";
import { useMemo, useRef } from "react";
import { createColumnHelper } from "@tanstack/react-table";
import { AlertTriangle, Check, Wrench } from "lucide-react";
import type { Features } from "@/lib/table";
import { PO_STATUS, REQUEST_STATUS, REQUEST_TYPE, money, qtyFmt } from "@/lib/shared";
import { altText, ruleText } from "@/lib/units";
import { fmtDate, fmtDateTime } from "@/lib/time";
import DataTable, { type Facet } from "./DataTable";
import { Badge, Empty } from "./ui";
import PdfButton from "./PdfButton";
import StockCell from "./StockCell";

// ---------------- requests ----------------
export type ReqRow = {
  id: number; ref: string; site_name: string; type: string; items: string; lines: number; requester_name: string;
  required_by: string; submitted: string; status: string; overdue: boolean;
  /** Shown to Owner/Admin: submitted and not closed, cancelled or rejected yet (blinks). */
  open?: boolean;
  /** Steps of this request and the one it is at (steps.length = all done); null when rejected or cancelled. */
  progress: { steps: string[]; at: number; next: string } | null;
  /** The papers of this request that can be downloaded, in the order they were made. */
  docs: ReqDoc[];
};
export type ReqDoc = { kind: "request" | "po" | "grn" | "gin"; id: number; number: string };
const DOC_LABEL = { request: "MRF", po: "LPO", grn: "GRN", gin: "GIN" };

/** One small PDF button per paper. When there are two of a kind, the last digits tell them apart. */
function DocButtons({ docs }: { docs: ReqDoc[] }) {
  if (!docs.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Download PDFs">
      {docs.map((d) => (
        <PdfButton key={`${d.kind}${d.id}`} row href={`/api/pdf/${d.kind}/${d.id}`} name={d.number}
          label={docs.filter((x) => x.kind === d.kind).length > 1 ? `${DOC_LABEL[d.kind]} ${d.number.slice(-4)}` : DOC_LABEL[d.kind]} />
      ))}
    </div>
  );
}

/** The request page's Progress in one line: a tick per finished step, a ring on the current one, and what comes next. */
function MiniProgress({ p }: { p: NonNullable<ReqRow["progress"]> }) {
  const all = p.at >= p.steps.length;
  return (
    <div className="w-36 max-md:w-full" role="img" aria-label={`Progress: ${p.at} of ${p.steps.length} steps done${all ? "" : `. Next: ${p.next}`}`}>
      <div className="flex items-center" aria-hidden>
        {p.steps.map((s, i) => (
          <span key={s} title={`${s}: ${i < p.at ? "done" : i === p.at ? "next" : "to do"}`} className={`flex items-center ${i ? "flex-1" : ""}`}>
            {i > 0 && <span className={`h-0.5 flex-1 ${i <= p.at ? (all ? "bg-emerald-500" : "bg-indigo-500") : "bg-slate-200"}`} />}
            <span className={`flex size-4 shrink-0 items-center justify-center rounded-full max-md:size-5 ${i < p.at ? (all ? "bg-emerald-600 text-white" : "bg-indigo-600 text-white") : i === p.at ? "bg-white ring-2 ring-indigo-600 ring-inset" : "bg-white ring-1 ring-slate-300 ring-inset"}`}>
              {i < p.at ? <Check className="size-2.5 max-md:size-3" strokeWidth={4} /> : i === p.at ? <span className="size-1.5 rounded-full bg-indigo-600" /> : null}
            </span>
          </span>
        ))}
      </div>
      <div className="mt-1 text-xs whitespace-nowrap text-slate-500" aria-hidden>{all ? "All steps done" : <>Next: <span className="font-medium text-slate-800">{p.next}</span></>}</div>
    </div>
  );
}
const rq = createColumnHelper<Features, ReqRow>();
const reqColumns = [
  rq.accessor("ref", {
    header: "Request", sortFn: "alphanumeric",
    cell: (i) => (
      <div>
        <div className="flex items-center gap-2">
          {i.row.original.open && <span className="blink inline-block size-2.5 shrink-0 rounded-full bg-rose-500 ring-2 ring-rose-200" title="Not closed yet" role="img" aria-label="Not closed yet" />}
          <Link className="whitespace-nowrap font-semibold text-slate-900 hover:text-indigo-600" href={`/requests/${i.row.original.id}`}>{i.getValue()}</Link>
        </div>
        <div className="flex items-center gap-1 text-xs text-slate-500">{i.row.original.type !== "material" && <Wrench className="size-3" aria-label={REQUEST_TYPE[i.row.original.type]} />}{i.row.original.site_name}</div>
      </div>
    ),
  }),
  rq.accessor("items", {
    header: "Items and PDFs", enableSorting: false,
    cell: (i) => <div className="md:max-w-[11rem] 2xl:max-w-[22rem]"><div className="max-w-[11rem] truncate text-slate-600 2xl:max-w-[22rem] max-md:max-w-none max-md:line-clamp-2 max-md:whitespace-normal" title={i.getValue()}>{i.getValue()}<span className="ml-1 text-xs text-slate-400">· {i.row.original.lines} line{i.row.original.lines === 1 ? "" : "s"}</span></div><DocButtons docs={i.row.original.docs} /></div>,
  }),
  rq.accessor("status", {
    header: "Status and progress", filterFn: "equalsString", sortFn: "alphanumeric", meta: { wide: true },
    cell: (i) => (
      <div className="space-y-2">
        <div className={i.row.original.open ? "blink inline-block" : ""}><Badge status={i.getValue()} /></div>
        {i.row.original.progress && <MiniProgress p={i.row.original.progress} />}
      </div>
    ),
  }),
  rq.accessor("requester_name", { header: "Raised by", sortFn: "text" }),
  rq.accessor("required_by", {
    header: "Required by", sortFn: "alphanumeric",
    cell: (i) => <span className={`whitespace-nowrap ${i.row.original.overdue ? "font-medium text-rose-700" : ""}`}>{i.row.original.overdue && <AlertTriangle className="mr-1 inline size-3.5" aria-label="Past due" />}{fmtDateTime(i.getValue())}</span>,
  }),
];
const REQ_FACET: Facet = {
  column: "status", label: "status",
  options: ["draft", "approved_stock_check", "pending_approval", "to_buy", "po_raised", "partially_delivered", "delivered", "in_stock", "tools_out", "ready_to_close", "closed", "rejected", "cancelled"].map((v) => ({ value: v, label: REQUEST_STATUS[v] })),
};

export function RequestsTable({ rows, initialStatus }: { rows: ReqRow[]; initialStatus?: string }) {
  return (
    <DataTable data={rows} columns={reqColumns} facet={REQ_FACET} initialFacet={initialStatus} searchPlaceholder="Search MRF no., item, person…"
      rowHref={(r) => `/requests/${r.id}`} empty={<Empty title="No requests here">Raise one with “New request”, or clear the filters.</Empty>} />
  );
}

// ---------------- purchase orders ----------------
export type PoRow = { id: number; number: string; created_at: string; supplier_name: string; site_name: string; created_by_name: string; grand: number; payment_ref: string; status: string; requests?: string };
const pc = createColumnHelper<Features, PoRow>();
const poColumns = [
  pc.accessor("number", { header: "LPO", sortFn: "alphanumeric", cell: (i) => (
    <div className="flex items-start justify-between gap-3 md:block">
      <Link className="whitespace-nowrap font-semibold text-slate-900 hover:text-indigo-600" href={`/pos/${i.row.original.id}`}>{i.getValue()}</Link>
      <div className="md:mt-1.5"><PdfButton row href={`/api/pdf/po/${i.row.original.id}`} name={i.getValue()} /></div>
    </div>
  ) }),
  pc.accessor("created_at", { header: "Date", sortFn: "alphanumeric", cell: (i) => <span className="whitespace-nowrap">{fmtDate(i.getValue())}</span> }),
  pc.accessor("supplier_name", { header: "Supplier", sortFn: "text", cell: (i) => <span className="font-medium text-slate-900">{i.getValue()}</span> }),
  pc.accessor("site_name", { header: "Deliver to", sortFn: "text" }),
  pc.accessor("requests", { header: "Requests", sortFn: "alphanumeric", cell: (i) => i.getValue() ? <span className="whitespace-nowrap text-xs">{i.getValue()}</span> : <span className="text-xs text-slate-400">Direct</span> }),
  pc.accessor("created_by_name", { header: "Raised by", sortFn: "text" }),
  pc.accessor("grand", { header: "AED incl. VAT", sortFn: "basic", cell: (i) => money(i.getValue()) }),
  pc.accessor("payment_ref", { header: "Payment", enableSorting: false, cell: (i) => i.getValue() ? <span className="text-xs">{i.getValue()}</span> : <span className="text-slate-300">—</span> }),
  pc.accessor("status", { header: "Status", filterFn: "equalsString", sortFn: "alphanumeric", cell: (i) => <Badge status={i.getValue()} kind="po" /> }),
];
const PO_FACET: Facet = { column: "status", label: "status", options: Object.entries(PO_STATUS).map(([value, label]) => ({ value, label })) };

export function PosTable({ rows }: { rows: PoRow[] }) {
  return (
    <DataTable data={rows} columns={poColumns} facet={PO_FACET} numeric={["grand"]} searchPlaceholder="Search LPO, supplier, site…"
      initialSort={[{ id: "number", desc: true }]} rowHref={(r) => `/pos/${r.id}`} empty={<Empty title="No purchase orders">Raise one from lines marked “to buy”.</Empty>} />
  );
}

// ---------------- suppliers ----------------
export type SupRow = { id: number; name: string; contact: string; categories: string; pos: number; spend: number; last_quote: string; last_delivery: string; active: boolean };
const su = createColumnHelper<Features, SupRow>();
const supColumns = [
  su.accessor("name", {
    header: "Supplier", sortFn: "text",
    cell: (i) => (
      <div>
        <Link className="font-semibold text-slate-900 hover:text-indigo-600" href={`/suppliers/${i.row.original.id}`}>{i.getValue()}</Link>
        {!i.row.original.active && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">Inactive</span>}
        {i.row.original.contact && <div className="text-xs text-slate-500">{i.row.original.contact}</div>}
      </div>
    ),
  }),
  su.accessor("categories", { header: "Supplies", enableSorting: false, cell: (i) => <div className="max-w-[18rem] truncate text-slate-600" title={i.getValue()}>{i.getValue() || <span className="text-slate-300">—</span>}</div> }),
  su.accessor("pos", { header: "POs", sortFn: "basic" }),
  su.accessor("spend", { header: "Spend AED", sortFn: "basic", cell: (i) => money(i.getValue()) }),
  su.accessor("last_quote", { header: "Last quote", sortFn: "alphanumeric", cell: (i) => i.getValue() ? <span className="whitespace-nowrap">{fmtDate(i.getValue())}</span> : <span className="text-slate-300">—</span> }),
  su.accessor("last_delivery", { header: "Last delivery", sortFn: "alphanumeric", cell: (i) => i.getValue() ? <span className="whitespace-nowrap">{fmtDate(i.getValue())}</span> : <span className="text-slate-300">—</span> }),
];
export function SuppliersTable({ rows }: { rows: SupRow[] }) {
  return (
    <DataTable data={rows} columns={supColumns} numeric={["pos", "spend"]} searchPlaceholder="Search suppliers, items…"
      initialSort={[{ id: "name", desc: false }]} rowHref={(r) => `/suppliers/${r.id}`} empty={<Empty title="No suppliers yet">Add one below, or when raising a PO.</Empty>} />
  );
}

// ---------------- stock ----------------
export type StockRow = { id: number; name: string; unit: string; category: string; reorder: number; total: number; low: boolean; out?: number; alt_unit?: string | null; alt_per?: number | null; [store: `s_${number}`]: number };

export function StockTable({ rows, stores, actions, editable = [], tools = false }: { rows: StockRow[]; stores: { id: number; store_name: string }[]; actions?: Record<number, React.ReactNode>; editable?: number[]; tools?: boolean }) {
  const sc = createColumnHelper<Features, StockRow>();
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const editRef = useRef(editable);
  editRef.current = editable;
  // columns depend on the company's stores, so they are built once per store list
  const columns = useStableColumns(stores.map((s) => s.id).join(",") + (tools ? ":t" : ""), () => [
    sc.accessor("name", {
      header: "Item", sortFn: "text",
      cell: (i) => (
        <div>
          <span className="font-medium text-slate-900">{i.getValue()}</span>
          {ruleText(i.row.original) && <span className="block text-xs text-slate-500">{ruleText(i.row.original)} · {altText(i.row.original, i.row.original.total)} in all</span>}
          {i.row.original.low && <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-amber-50 px-1.5 py-px text-[11px] font-semibold text-amber-800 ring-1 ring-amber-600/20"><AlertTriangle className="size-3" aria-hidden />Low</span>}
          {i.row.original.category && <div className="text-xs text-slate-500">{i.row.original.category}</div>}
        </div>
      ),
    }),
    sc.accessor("unit", { header: "Unit", enableSorting: false }),
    ...stores.map((s) =>
      sc.accessor((r) => r[`s_${s.id}`] || 0, {
        id: `s_${s.id}`, header: s.store_name, sortFn: "basic",
        cell: (i) => <StockCell value={(i.getValue() as number) || 0} itemId={i.row.original.id} itemName={i.row.original.name} unit={i.row.original.unit} siteId={s.id} storeName={s.store_name} editable={editRef.current.includes(s.id)} />,
      }),
    ),
    sc.accessor("total", { header: tools ? "In stores" : "Total", sortFn: "basic", cell: (i) => <span className="font-semibold text-slate-900">{qtyFmt(i.getValue())}</span> }),
    ...(tools ? [sc.accessor((r) => r.out || 0, { id: "out", header: "Out on loan", sortFn: "basic", cell: (i) => (i.getValue() as number) ? <span className="font-medium text-amber-700">{qtyFmt(i.getValue() as number)}</span> : <span className="text-slate-300">0</span> })] : []),
    sc.display({ id: "actions", header: "Reorder level", cell: (i) => actionsRef.current?.[i.row.original.id] ?? qtyFmt(i.row.original.reorder) }),
  ]);
  return (
    <DataTable data={rows} columns={columns} numeric={["total", "out", ...stores.map((s) => `s_${s.id}`)]} pageSize={20} searchPlaceholder={tools ? "Search tools…" : "Search materials…"}
      initialSort={[{ id: "name", desc: false }]} empty={<Empty title={tools ? "No tools or equipment yet" : "No materials yet"}>{tools ? "Add one below, or move an item here from Materials with the ⇄ button." : undefined}</Empty>} />
  );
}

function useStableColumns<T>(key: string, make: () => T): T {
  return useMemo(make, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
