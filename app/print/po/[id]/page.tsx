import { notFound } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { lpoHtml } from "@/lib/lpo";
import { canReports, canSeePos, getPo } from "@/lib/queries";
import PrintButton from "@/components/PrintButton";

export default async function PrintLpo({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const po = getPo(Number(id), ctx.cid);
  if (!po || !(canSeePos(ctx.who) || canReports(ctx.who))) notFound();
  return (
    <div className="mx-auto max-w-[820px] bg-white p-6">
      <PrintButton />
      <div dangerouslySetInnerHTML={{ __html: lpoHtml(po.id, ctx.cid) }} />
    </div>
  );
}
