import { notFound, redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canManage, getLines, getRequest, positionOf } from "@/lib/queries";
import { Flash, PageHead } from "@/components/ui";
import RequestForm from "@/components/RequestForm";
import { requestFormData } from "@/lib/forms";

export default async function EditDraftPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const req = await getRequest(Number(id), ctx.cid);
  if (!req) notFound();
  if (!req.is_draft || (req.requested_by !== ctx.who.id && !canManage(ctx.who))) redirect(`/requests/${id}`);
  return (
    <div>
      <PageHead title={`Edit draft #${req.id}`} sub="Only the person who raised it, or a manager, can edit or submit a draft." />
      <Flash sp={sp} />
      <RequestForm {...await requestFormData(ctx.cid)} id={req.id} header={req} lines={await getLines(req.id)} role={await positionOf(ctx.cid, req.requested_by)} />
    </div>
  );
}
