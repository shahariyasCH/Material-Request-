// Reads a photo of a supplier's delivery note with Claude and matches it to the lines of the PO,
// so the receive form (GRN) can be filled in for the store keeper to check.
// Needs Claude API credentials on the server: ANTHROPIC_API_KEY in .env.local (or an `ant auth login` profile).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export function dnReaderReady(): boolean {
  const e = process.env;
  if (e.MR_DN_READER === "0") return false;
  if (e.ANTHROPIC_API_KEY || e.ANTHROPIC_AUTH_TOKEN || e.ANTHROPIC_PROFILE) return true;
  try {
    return fs.existsSync(path.join(os.homedir(), ".config", "anthropic"));
  } catch {
    return false;
  }
}

const DnSchema = z.object({
  readable: z.boolean().describe("false if the photo is not a delivery note or cannot be read"),
  dn_ref: z.string().nullable().describe("The delivery note / DO number printed on the note"),
  lines: z.array(z.object({
    po_line_id: z.number().int().describe("id of the matching PO line from the list given"),
    qty_delivered: z.number().describe("Quantity delivered for this line, in the PO line's unit"),
    qty_rejected: z.number().nullable().describe("Quantity marked rejected, damaged or short on the note, if written"),
    reject_reason: z.string().nullable().describe("Short reason written for a rejection, e.g. wet bags"),
    batch_date: z.string().nullable().describe("Batch or manufacturing date as YYYY-MM-DD, if printed"),
    expiry_date: z.string().nullable().describe("Expiry date as YYYY-MM-DD, if printed"),
  })),
  unmatched: z.array(z.string()).describe("Items on the note that match no PO line"),
  notes: z.string().nullable().describe("Anything the store keeper should check, in one or two short sentences"),
});
export type DnReading = z.infer<typeof DnSchema>;

export type PoLineForReading = { id: number; description: string; unit: string; qty_left: number };

export async function readDeliveryNote(image: Buffer, mediaType: "image/jpeg" | "image/png" | "image/webp", po: { number: string; supplier: string }, lines: PoLineForReading[]):
  Promise<{ ok: true; reading: DnReading } | { ok: false; message: string }> {
  if (!dnReaderReady()) return { ok: false, message: "Reading photos is not set up on this server (no Claude API key)." };
  const client = new Anthropic();
  const list = lines.map((l) => `- po_line_id ${l.id}: ${l.description} — ${l.qty_left} ${l.unit} still to come`).join("\n");
  try {
    const msg = await client.beta.messages.parse({
      model: "claude-opus-5-5",
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { format: betaZodOutputFormat(DnSchema) },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: image.toString("base64") } },
          { type: "text", text:
`This is a photo of a supplier's delivery note for purchase order ${po.number} from ${po.supplier}, taken by our store keeper when the goods arrived.

The PO lines still waiting for goods are:
${list}

Read the delivery note and match each delivered item to one PO line by its description (suppliers often use their own wording, sizes or codes). Give quantities in the PO line's unit; if the note uses a different unit, convert only when the conversion is printed or obvious, otherwise give the number as written and say so in notes. Report a rejected or damaged quantity only when the note shows one (crossed out, "rejected", "damaged", "short", a lower received figure). Dates as YYYY-MM-DD. Leave out anything you cannot read rather than guessing; the store keeper checks every number before saving.` },
        ],
      }],
    });
    if (msg.stop_reason === "refusal") return { ok: false, message: "The photo could not be read. Fill in the form by hand." };
    if (msg.stop_reason === "max_tokens" || !msg.parsed_output) return { ok: false, message: "The reading was cut short. Try a clearer photo, or fill in the form by hand." };
    const r = msg.parsed_output;
    const ids = new Set(lines.map((l) => l.id));
    const date = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
    r.lines = r.lines.filter((l) => ids.has(l.po_line_id) && l.qty_delivered >= 0).map((l) => ({ ...l, batch_date: date(l.batch_date), expiry_date: date(l.expiry_date) }));
    return { ok: true, reading: r };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "The Claude API key on the server was refused. Check ANTHROPIC_API_KEY in .env.local." };
    if (e instanceof Anthropic.RateLimitError) return { ok: false, message: "Too many photos read just now. Wait a minute and try again." };
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, message: "Could not reach the photo reader (no internet?). Fill in the form by hand." };
    if (e instanceof Anthropic.APIError) return { ok: false, message: `The photo reader failed (${e.status}). Fill in the form by hand.` };
    throw e;
  }
}
