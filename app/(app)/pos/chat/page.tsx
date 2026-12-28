import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canPage, poCanEdit, NO_PAGE } from "@/lib/queries";
import { assistantReady } from "@/lib/assistant";
import { PageHead } from "@/components/ui";
import ChatAssistant from "@/components/ChatAssistant";

/** The LPO agent: fills an LPO from a chat. Confirm saves a draft; it goes to the supplier from the LPO page. */
export default async function ChatLpoPage() {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "pos") || !poCanEdit(ctx.who)) redirect(NO_PAGE);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHead title="LPO by chat" sub="Say the request, supplier and prices. Saved as a draft." />
      <ChatAssistant mode="lpo" ready={assistantReady()} manualHref="/pos/new" manualLabel="Use the LPO form"
        confirmLabel="Confirm and save draft LPO"
        intro="Hello! Which request is this LPO for, which supplier, and the price of each item?"
        examples={["LPO for request 11 from Al Noor, cement 18, blocks 2.5, deliver tomorrow", "Same prices as last time, from the usual block supplier"]} />
    </div>
  );
}
