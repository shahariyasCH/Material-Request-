import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { canPage, NO_PAGE } from "@/lib/queries";
import { assistantReady } from "@/lib/assistant";
import { PageHead } from "@/components/ui";
import ChatAssistant from "@/components/ChatAssistant";

export default async function ChatStockPage() {
  const ctx = await requireCtx();
  if (!canPage(ctx.who, "stock")) redirect(NO_PAGE);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHead title="Stock by voice" sub="Ask about stock, or tell a count." />
      <ChatAssistant mode="stock" ready={assistantReady()} manualHref="/stock" manualLabel="Back to Stock"
        confirmLabel="Confirm stock change"
        intro="Hello! Ask me about stock, like how much cement we have, or tell me a count or a change."
        examples={["How much cement do we have?", "What is running low?", "I counted 40 bags of cement"]} />
    </div>
  );
}
