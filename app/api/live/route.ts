import { currentCtx } from "@/lib/auth";
import { liveVersion } from "@/lib/live";

export const dynamic = "force-dynamic";

/** Asked every few seconds by open pages: has anything changed? Carries no details, only a version. */
export async function GET() {
  const ctx = await currentCtx();
  if (!ctx) return Response.json({ v: null }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return Response.json({ v: await liveVersion(ctx.cid) }, { headers: { "Cache-Control": "no-store" } });
}
