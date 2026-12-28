import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { assistantReady } from "@/lib/assistant";
import { PageHead } from "@/components/ui";
import ChatAssistant from "@/components/ChatAssistant";

export default async function ChatReceivePage() {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "receiving")) redirect(NO_PAGE);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHead title="Receive by chat" sub="Say what arrived. Check it. Confirm." />
      <ChatAssistant mode="receive" ready={assistantReady()} manualHref="/receiving" manualLabel="Back to Receiving"
        confirmLabel="Confirm and save GRN"
        intro="Hello! Which delivery has arrived? Tell me the LPO number or the supplier's name."
        examples={["Truck from the block supplier arrived", "Cement delivery came, 50 bags, 2 bags wet, kept in the main store"]} />
    </div>
  );
}
