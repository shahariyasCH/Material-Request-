import { redirect } from "next/navigation";
import { requireCtx } from "@/lib/auth";
import { accountsOnly, canRaise } from "@/lib/queries";
import { assistantReady } from "@/lib/assistant";
import { PageHead } from "@/components/ui";
import ChatAssistant from "@/components/ChatAssistant";

export default async function ChatRequestPage() {
  const ctx = await requireCtx();
  if (!canRaise(ctx.who)) redirect(accountsOnly(ctx.who) ? "/accounts" : "/requests?err=You cannot raise requests. Ask the Owner/Admin to tick “Raise requests” for you on the Users page.");
  return (
    <div className="mx-auto max-w-2xl">
      <PageHead title="Chat request" sub="Say what you need. Check it. Send." />
      <ChatAssistant mode="request" ready={assistantReady()} manualHref="/requests/new?manual=1" manualLabel="Use the form"
        confirmLabel="Confirm and send request"
        intro="Hello! What do you need? Tell me the items, how many, and when you need them."
        examples={["20 bags of cement and 5 safety helmets for tomorrow morning", "I need 2 rolls of mesh by Sunday 9 am"]} />
    </div>
  );
}
