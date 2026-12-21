import { requireCtx } from "@/lib/auth";
import { positionOf } from "@/lib/queries";
import { requestFormData } from "@/lib/forms";
import { Flash, PageHead } from "@/components/ui";
import RequestForm from "@/components/RequestForm";

export default async function NewRequestPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  return (
    <div>
      <PageHead title="New material request (MRF)" sub="Saved as a draft first. The MRF number is given when you submit." />
      <Flash sp={sp} />
      <RequestForm {...requestFormData(ctx.cid)} role={positionOf(ctx.cid, ctx.who.id)} />
    </div>
  );
}
