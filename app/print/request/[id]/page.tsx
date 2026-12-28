import { notFound } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { mrfHtml } from "@/lib/mrf";
import { canSeeRequest, getRequest } from "@/lib/queries";
import PrintButton from "@/components/PrintButton";

/** The printed MRF: the same form as the approval email, plus the shelf-life reference page.
 *  ?embed=1 is the picture of the form the chat shows after a request is sent: the form alone, no buttons. */
export default async function PrintMrf({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireCtx();
  const { id } = await params;
  const embed = (await searchParams).embed === "1";
  const req = await getRequest(Number(id), ctx.cid);
  if (!req || !canSeeRequest(ctx.who, req)) notFound();
  return (
    <div className={`mx-auto max-w-[1140px] bg-white text-black ${embed ? "p-3" : "p-6"}`}>
      <style>{"@page{size:A4 landscape;margin:12mm}"}</style>
      {!embed && <PrintButton />}
      <div dangerouslySetInnerHTML={{ __html: await mrfHtml(req.id, ctx.cid, { reference: !embed }) }} />
    </div>
  );
}
