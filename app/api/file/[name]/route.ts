import fs from "node:fs";
import path from "node:path";
import { currentCtx } from "@/lib/auth";
import { UPLOAD_DIR } from "@/lib/db";

const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".pdf": "application/pdf" };

/** Serves uploaded photos to signed-in users only (mr_file). The uploads folder itself is never public. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const ctx = await currentCtx();
  if (!ctx) return new Response("Sign in first.", { status: 401 });
  const { name } = await params;
  if (!/^[\w.-]+$/.test(name)) return new Response("Not found", { status: 404 });
  // files are named with their company: only that company's people can open them
  const m = /-c(\d+)-/.exec(name);
  if (m && Number(m[1]) !== ctx.cid && !ctx.who.isAdmin) return new Response("Not found", { status: 404 });
  const file = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(file)) return new Response("Not found", { status: 404 });
  return new Response(fs.readFileSync(file), {
    headers: { "Content-Type": TYPES[path.extname(name).toLowerCase()] || "application/octet-stream", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" },
  });
}
