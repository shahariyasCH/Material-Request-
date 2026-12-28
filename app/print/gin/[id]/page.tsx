import { notFound } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { getGin, ginHtml } from "@/lib/gin";
import { canSeeRequest, getRequest } from "@/lib/queries";
import PrintButton from "@/components/PrintButton";

/** The printed Goods Issue Note. */
export default async function PrintGin({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const g = await getGin(Number(id), ctx.cid);
  const req = g ? await getRequest(g.request_id, ctx.cid) : null;
  if (!g || !req || !canSeeRequest(ctx.who, req)) notFound();
  return (
    <div className="mx-auto max-w-[940px] bg-white p-6 text-black">
      <style>{"@page{size:A4 portrait;margin:10mm}"}</style>
      <PrintButton />
      <div dangerouslySetInnerHTML={{ __html: await ginHtml(g.id, ctx.cid) }} />
    </div>
  );
}
