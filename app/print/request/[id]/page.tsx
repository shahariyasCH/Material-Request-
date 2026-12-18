import { notFound } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { mrfHtml } from "@/lib/mrf";
import { canSeeRequest, getRequest } from "@/lib/queries";
import PrintButton from "@/components/PrintButton";

/** The printed MRF: the same form as the approval email, plus the shelf-life reference page. */
export default async function PrintMrf({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const req = getRequest(Number(id), ctx.cid);
  if (!req || !canSeeRequest(ctx.who, req)) notFound();
  return (
    <div className="mx-auto max-w-[1140px] bg-white p-6 text-black">
      <style>{"@page{size:A4 landscape;margin:12mm}"}</style>
      <PrintButton />
      <div dangerouslySetInnerHTML={{ __html: mrfHtml(req.id, ctx.cid, { reference: true }) }} />
    </div>
  );
}
