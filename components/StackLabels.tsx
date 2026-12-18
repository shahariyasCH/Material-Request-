"use client";
import { useEffect } from "react";

/** On phones, tables marked .tbl-stack show each row as a block; each cell needs its column name as a label. */
function label() {
  for (const t of Array.from(document.querySelectorAll<HTMLTableElement>("table.tbl-stack"))) {
    const heads = Array.from(t.querySelectorAll("thead th")).map((th) => (th.textContent || "").trim());
    for (const tr of Array.from(t.querySelectorAll("tbody tr, tfoot tr"))) {
      let i = 0;
      for (const td of Array.from(tr.children) as HTMLTableCellElement[]) {
        const span = td.colSpan || 1;
        if (span === 1 && heads[i] && td.getAttribute("data-label") !== heads[i]) td.setAttribute("data-label", heads[i]);
        i += span;
      }
    }
  }
}

export default function StackLabels() {
  useEffect(() => {
    label();
    let t: ReturnType<typeof setTimeout> | undefined;
    const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(label, 30); });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => { mo.disconnect(); clearTimeout(t); };
  }, []);
  return null;
}
