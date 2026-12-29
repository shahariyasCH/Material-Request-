"use client";
import { useEffect, useState } from "react";
import { Download, LoaderCircle } from "lucide-react";

/** The size used inside list rows: small on a computer, finger-size on a phone. */
const ROW = "btn btn-sm md:h-7 md:px-2 md:text-xs";

/** Small button that saves a PDF: one tap and the download starts. `href` is an /api/pdf address; `name` says what it is ("MRF-JVC-2026-0001"). */
export default function PdfButton({ href, name, label = "PDF", row, className = row ? ROW : "btn btn-sm" }: { href: string; name: string; label?: string; row?: boolean; className?: string }) {
  // Making a PDF takes a second or two: show that the tap worked, and ignore a second tap meanwhile.
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setBusy(false), 3000);
    return () => clearTimeout(t);
  }, [busy]);
  return (
    <a href={`${href}${href.includes("?") ? "&" : "?"}dl=1`} className={className} aria-label={`${label}: download ${name}`} title={`Download ${name} as PDF`}
      onClick={(e) => { if (busy) e.preventDefault(); else setBusy(true); }}>
      {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <Download className="size-3.5" aria-hidden />}{label}
    </a>
  );
}
