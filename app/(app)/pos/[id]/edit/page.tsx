import { notFound, redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { poFormData } from "@/lib/poform";
import { getPo, poCanEdit } from "@/lib/queries";
import { Flash, PageHead } from "@/components/ui";
import PoForm from "@/components/PoForm";

export default async function EditPoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const sp = await searchParams;
  const po = await getPo(Number(id), ctx.cid);
  if (!po) notFound();
  if (!poCanEdit(ctx.who)) redirect(`/pos/${po.id}?err=You cannot edit POs.`);
  if (!["draft", "pending_approval", "rejected", "approved"].includes(po.status)) redirect(`/pos/${po.id}?err=A PO can be edited only until it is sent to the supplier.`);
  const d = await poFormData(ctx.cid, po.site_id, po.id);
  return (
    <div>
      <PageHead title={`Edit ${po.number}`} sub="Any change sends it back for purchase approval. Lines taken off go back to “to buy”." />
      <Flash sp={sp} />
      <PoForm id={po.id} siteId={po.site_id} sites={d.sites} candidates={d.candidates} suppliers={d.suppliers} selected={d.selected} direct={d.direct} items={d.items} store={d.store} vatDefault={d.vatDefault} header={po} advice={d.advice} itemQuotes={d.itemQuotes} web={d.web} />
    </div>
  );
}
