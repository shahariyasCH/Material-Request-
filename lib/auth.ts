import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { checkPassword, one, run } from "./db";
import { companies, loadWho, getSettings, type Ctx, type Who } from "./queries";
import { now } from "./time";

const SESSION_COOKIE = "mr_session";
const COMPANY_COOKIE = "mr_company";
const SESSION_DAYS = 14;

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

/** Wrong passwords per email: after LOCK_AFTER in LOCK_MINUTES, that email is locked for LOCK_MINUTES (kept in memory). */
const LOCK_AFTER = 8;
const LOCK_MINUTES = 15;
const failures = new Map<string, number[]>();
export function loginLocked(email: string): boolean {
  const key = email.trim().toLowerCase();
  const since = Date.now() - LOCK_MINUTES * 60_000;
  const recent = (failures.get(key) || []).filter((t) => t > since);
  if (recent.length) failures.set(key, recent); else failures.delete(key);
  return recent.length >= LOCK_AFTER;
}

export async function login(email: string, password: string): Promise<boolean> {
  const key = email.trim().toLowerCase();
  if (loginLocked(key)) return false;
  const u = await one<any>("SELECT * FROM users WHERE email=? AND active=1", email.trim());
  if (!u || !checkPassword(password, u.password_hash)) {
    failures.set(key, [...(failures.get(key) || []), Date.now()]);
    return false;
  }
  failures.delete(key);
  const token = crypto.randomBytes(32).toString("base64url");
  const exp = new Date(Date.now() + SESSION_DAYS * 86400000);
  await run("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)", hash(token), u.id, now(exp), now());
  const c = await cookies();
  c.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", expires: exp, secure: process.env.NODE_ENV === "production" && process.env.APP_URL?.startsWith("https") });
  return true;
}

export async function logout() {
  const c = await cookies();
  const t = c.get(SESSION_COOKIE)?.value;
  if (t) await run("DELETE FROM sessions WHERE token_hash=?", hash(t));
  c.delete(SESSION_COOKIE);
}

export async function setCompany(cid: number) {
  const c = await cookies();
  c.set(COMPANY_COOKIE, String(cid), { httpOnly: true, sameSite: "lax", path: "/", maxAge: 365 * 86400 });
}

export type AppCtx = Ctx & { company: { id: number; name: string }; companies: { id: number; name: string }[]; settings: Record<string, string> };

/** The current person and company, or null when not signed in. */
export const currentCtx = cache(async (): Promise<AppCtx | null> => {
  const c = await cookies();
  const t = c.get(SESSION_COOKIE)?.value;
  if (!t) return null;
  const s = await one<any>("SELECT * FROM sessions WHERE token_hash=?", hash(t));
  if (!s || s.expires_at < now()) return null;
  const list = await companies();
  if (!list.length) return null;
  const want = Number(c.get(COMPANY_COOKIE)?.value);
  const company = list.find((x) => x.id === want) || list[0];
  const who = await loadWho(s.user_id, company.id);
  if (!who) return null;
  const u = await one<any>("SELECT has_construction FROM users WHERE id=?", who.id);
  if (!u?.has_construction && !who.isAdmin) return null;
  return { cid: company.id, who, company, companies: list, settings: await getSettings(company.id) };
});

/** Page start-up (mr_bootstrap): signed in, construction access, current company, the person and their roles. */
export async function requireCtx(): Promise<AppCtx> {
  const ctx = await currentCtx();
  if (!ctx) redirect("/login");
  return ctx;
}

export type { Who };
