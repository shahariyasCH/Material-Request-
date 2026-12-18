"use client";
// Generic data table on TanStack Table v9: global search, one facet of filter chips, sortable headers,
// client pagination, and rows that open their record. Markup and accessibility are ours; Table owns the models.
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Search } from "lucide-react";
import { features } from "@/lib/table";

export type Facet = { column: string; label: string; options: { value: string; label: string }[] };

type Props<T> = {
  data: T[];
  columns: any[];
  searchPlaceholder?: string;
  facet?: Facet;
  initialSort?: { id: string; desc: boolean }[];
  pageSize?: number;
  numeric?: string[];
  rowHref?: (row: T) => string;
  empty?: React.ReactNode;
  toolbarEnd?: React.ReactNode;
  initialFacet?: string;
};

export default function DataTable<T>({ data, columns, searchPlaceholder = "Search…", facet, initialSort = [], pageSize = 15, numeric = [], rowHref, empty, toolbarEnd, initialFacet }: Props<T>) {
  const router = useRouter();
  const initialState = useMemo(() => ({
    sorting: initialSort,
    pagination: { pageIndex: 0, pageSize },
    columnFilters: facet && initialFacet ? [{ id: facet.column, value: initialFacet }] : [],
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const table = useTable({
    features, columns, data, initialState,
    globalFilterFn: "includesString",
    getColumnCanGlobalFilter: (c: any) => !["actions"].includes(c.id),
  } as any) as any;

  const counts = useMemo(() => {
    if (!facet) return {};
    const m: Record<string, number> = {};
    for (const r of data as any[]) m[r[facet.column]] = (m[r[facet.column]] || 0) + 1;
    return m;
  }, [data, facet]);

  const s = table.state;
  const facetValue = facet ? (s.columnFilters.find((f: any) => f.id === facet.column)?.value as string | undefined) : undefined;
  const total = table.getPrePaginatedRowModel().rows.length;
  const { pageIndex, pageSize: size } = s.pagination;
  const from = total ? pageIndex * size + 1 : 0;
  const to = Math.min(total, (pageIndex + 1) * size);
  const rows = table.getRowModel().rows;

  return (
    <div className="card-flush">
      <div className="flex flex-col gap-3 border-b border-slate-100 p-3 sm:flex-row sm:items-center">
        <label className="relative block sm:w-72">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input type="search" className="input pl-9" placeholder={searchPlaceholder} value={s.globalFilter ?? ""} onChange={(e) => table.setGlobalFilter(e.target.value)} />
        </label>
        {facet && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Filter by ${facet.label}`}>
            {[{ value: "", label: "All" }, ...facet.options.filter((o) => counts[o.value])].map((o) => {
              const on = (facetValue || "") === o.value;
              return (
                <button key={o.value || "all"} type="button" aria-pressed={on}
                  onClick={() => table.getColumn(facet.column)?.setFilterValue(o.value || undefined)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition-colors ${on ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
                  {o.label}
                  <span className={`tabular-nums ${on ? "text-slate-300" : "text-slate-400"}`}>{o.value ? counts[o.value] : data.length}</span>
                </button>
              );
            })}
          </div>
        )}
        {toolbarEnd && <div className="sm:ml-auto">{toolbarEnd}</div>}
      </div>
      <div className="overflow-x-auto">
        <table className="tbl">
          <thead>
            {table.getHeaderGroups().map((g: any) => (
              <tr key={g.id}>
                {g.headers.map((h: any) => {
                  const sorted = h.column.getIsSorted();
                  const right = numeric.includes(h.column.id);
                  return (
                    <th key={h.id} aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined} className={right ? "text-right" : ""}>
                      {h.isPlaceholder ? null : h.column.getCanSort() ? (
                        <button type="button" onClick={h.column.getToggleSortingHandler()} className={`-mx-1 inline-flex items-center gap-1 rounded px-1 hover:text-slate-900 ${right ? "flex-row-reverse" : ""} ${sorted ? "text-slate-900" : ""}`}>
                          <table.FlexRender header={h} />
                          {sorted === "asc" ? <ArrowUp className="size-3.5" aria-hidden /> : sorted === "desc" ? <ArrowDown className="size-3.5" aria-hidden /> : <ChevronsUpDown className="size-3.5 text-slate-300" aria-hidden />}
                        </button>
                      ) : <table.FlexRender header={h} />}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {rows.map((r: any) => (
              <tr key={r.id} className={rowHref ? "cursor-pointer transition-colors hover:bg-slate-50" : ""}
                onClick={rowHref ? (e) => {
                  if ((e.target as HTMLElement).closest("a,button,input,select,form,label")) return;
                  router.push(rowHref(r.original));
                } : undefined}>
                {r.getAllCells().map((c: any) => (
                  <td key={c.id} className={numeric.includes(c.column.id) ? "num" : ""}><table.FlexRender cell={c} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <div className="p-4">{empty || <div className="py-8 text-center text-sm text-slate-500">Nothing matches.</div>}</div>}
      </div>
      {total > size && (
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-2.5 text-[13px] text-slate-500">
          <span>Showing <b className="font-medium text-slate-700">{from}–{to}</b> of <b className="font-medium text-slate-700">{total}</b></span>
          <div className="flex gap-1.5">
            <button type="button" className="btn btn-sm" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()} aria-label="Previous page"><ChevronLeft className="size-4" aria-hidden /></button>
            <button type="button" className="btn btn-sm" onClick={() => table.nextPage()} disabled={!table.getCanNextPage()} aria-label="Next page"><ChevronRight className="size-4" aria-hidden /></button>
          </div>
        </div>
      )}
    </div>
  );
}
