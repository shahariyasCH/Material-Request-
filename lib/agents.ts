// The agents of the Procurement flow. Each one does a routine step of the flow by itself, or helps a person do it.
// They follow the same rules as people (lib/mr.ts), act as a named "agent" (not as a user) and every step they take
// is in the request or LPO history under their name. Anything that sends, approves or pays still needs a person.
import crypto from "node:crypto";
import { run, val } from "./db";
import { setting } from "./queries";
import type { Ctx } from "./queries";
import { agentAs } from "./shared";

export type AgentKey = "request" | "stock" | "lpo" | "accounts" | "receiving" | "closing";

/** The six agents, in the order of the flow. `setting` = the on/off switch in Settings → Agents (on unless switched off). */
export const AGENTS: { key: AgentKey; name: string; does: string; how: string; setting?: string }[] = [
  { key: "request", name: agentAs("material request"), does: "Fills the material request from one message or by voice and asks for anything missing.", how: "New request → Chat request. The person confirms, then it is submitted." },
  { key: "stock", name: agentAs("stock check"), does: "Checks stock the moment a request is submitted. What the store has is In stock (ready to issue, no approval). Only what is not in stock goes to the approver: one email, one approval to buy, then the line is Ready to buy.", how: "Works by itself. An item that is not on the stock list counts as not in stock.", setting: "agent_stock" },
  { key: "lpo", name: agentAs("LPO"), does: "Fills the LPO from a chat: the request, the supplier and the prices.", how: "Purchase Orders → LPO by chat. The person confirms; emailing the supplier stays a button on the LPO." },
  { key: "accounts", name: agentAs("accounts"), does: "Gives each LPO a private link where the supplier uploads the proforma and the tax invoice, emails them to Accounts, and reminds Accounts of proformas left unpaid.", how: "The link is in the LPO email and on the LPO page. The reminder days are below.", setting: "agent_accounts" },
  { key: "receiving", name: agentAs("receiving"), does: "Records a delivery from a chat or by voice: which LPO, what arrived and anything rejected.", how: "Receiving → Receive by chat. The store keeper confirms." },
  { key: "closing", name: agentAs("closing"), does: "Closes a request by itself once every line is finished (issued, returned, rejected or cancelled).", how: "Works by itself. Requests with items still waiting in the store stay open for the store keeper.", setting: "agent_close" },
];

export const AGENT_SETTINGS = AGENTS.filter((a) => a.setting).map((a) => a.setting!) as string[];

export const agentName = (key: AgentKey) => AGENTS.find((a) => a.key === key)!.name;

/**
 * Is this agent switched on for the company? Settings → Agents; on unless switched off there. MR_AGENTS_DEFAULT=0 makes
 * them off unless switched on (the older tests, which do each step by hand, run that way).
 */
export async function agentOn(cid: number, key: AgentKey): Promise<boolean> {
  const a = AGENTS.find((x) => x.key === key);
  if (!a?.setting) return true;
  return await setting(cid, a.setting, process.env.MR_AGENTS_DEFAULT === "0" ? "0" : "1") !== "0";
}

/** The LPO's private upload link for the supplier (path; made the first time it is needed). Null when the Accounts agent is off. */
export async function supplierLink(cid: number, poId: number): Promise<string | null> {
  if (!await agentOn(cid, "accounts")) return null;
  let token = await val<string>("SELECT supplier_token FROM mr_pos WHERE id=? AND company_id=?", poId, cid);
  if (!token) {
    await run("UPDATE mr_pos SET supplier_token=? WHERE id=? AND company_id=? AND supplier_token IS NULL", crypto.randomBytes(24).toString("base64url"), poId, cid);
    token = await val<string>("SELECT supplier_token FROM mr_pos WHERE id=? AND company_id=?", poId, cid);
  }
  return token ? `/supplier/${token}` : null;
}

/**
 * The agent as the one doing the step. It has the coordinator's store and closing rights at every site, and no approver,
 * purchase approver or Accounts role, so it can never approve, buy or pay. user id 0 = no person; the history shows its name.
 */
export function agentCtx(cid: number, key: AgentKey): Ctx {
  const name = agentName(key);
  return { cid, who: { id: 0, name, email: "", isAdmin: false, roles: [{ role: "coordinator", site_id: null }], pages: [], agent: name } };
}
