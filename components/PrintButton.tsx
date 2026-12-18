"use client";

export default function PrintButton() {
  return (
    <div className="no-print mb-4 flex justify-end gap-2">
      <button type="button" className="btn" onClick={() => history.back()}>Back</button>
      <button type="button" className="btn btn-primary" onClick={() => window.print()}>Print</button>
    </div>
  );
}
