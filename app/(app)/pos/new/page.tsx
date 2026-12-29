import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { poFormData } from "@/lib/poform";
import { poCanEdit, sites } from "@/lib/queries";
import { Flash, PageHead } from "@/components/ui";
import PoForm from "@/components/PoForm";

export default async function NewPoPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await requireCtx();
  if (!poCanEdit(ctx.who)) redirect("/pos?err=Only a manager, a request approver or a purchase approver can raise a PO.");
  const sp = await searchParams;
  const list = await sites(ctx.cid);
  const siteId = Number(sp.site) || list[0]?.id;
  const d = await poFormData(ctx.cid, siteId);
  return (
    <div>
      <PageHead title="New purchase order (LPO)" sub="Pick “Approved – to buy” lines from requests, or add items bought directly for the store. It needs the purchase approver's OK before it goes to the supplier." />
      <Flash sp={sp} />
      <PoForm key={siteId} siteId={siteId} sites={d.sites} candidates={d.candidates} suppliers={d.suppliers} selected={{}} direct={[]} items={d.items} store={d.store} vatDefault={d.vatDefault} advice={d.advice} itemQuotes={d.itemQuotes} web={d.web}
        header={{ contact_person: d.defaultContact, vat_rate: d.vatDefault }} />
    </div>
  );
}
