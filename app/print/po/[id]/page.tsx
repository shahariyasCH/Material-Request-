import { notFound } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { lpoHtml } from "@/lib/lpo";
import { canReports, canSeeLpo, getPo } from "@/lib/queries";
import PrintButton from "@/components/PrintButton";

/** ?embed=1: the picture of the LPO shown in the chat, without the print button. */
export default async function PrintLpo({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ embed?: string }> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const embed = (await searchParams).embed === "1";
  const po = await getPo(Number(id), ctx.cid);
  if (!po || !(canSeeLpo(ctx.who) || canReports(ctx.who))) notFound();
  return (
    <div className={`mx-auto max-w-[820px] bg-white ${embed ? "p-3" : "p-6"}`}>
      {!embed && <PrintButton />}
      <div dangerouslySetInnerHTML={{ __html: await lpoHtml(po.id, ctx.cid) }} />
    </div>
  );
}
