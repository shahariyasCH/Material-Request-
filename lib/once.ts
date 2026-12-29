// The same save arriving twice (the signal dropped and the person tapped again, or a slow upload was sent twice) is
// done once: every form and chat sends a key with its save, and a second save with that key gets the first one's answer.
import { BusyError, run, val } from "./db";
import { MrError } from "./queries";

/** Nobody can say whether the first try was saved: the person has to look. */
export class UnsureError extends MrError {}
const UNSURE = "This was already sent and may be saved. Look in the list before you send it again.";
const FAILED = "!"; // the first try broke off with an unexpected error, perhaps after it was saved
const KEY = /^[\w-]{8,64}$/;
const stamp = (ms = 0) => new Date(Date.now() - ms).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** keep: false for an answer that is not a save (a refusal), so the person can put it right and send again. */
export async function once<T>(key: unknown, who: number | string, fn: () => Promise<T>, keep: (r: T) => boolean = () => true, waitMs = 20000): Promise<T> {
  if (typeof key !== "string" || !KEY.test(key)) return fn();
  const k = `${who}:${key}`;
  for (const end = Date.now() + waitMs; ;) {
    if ((await run("INSERT IGNORE INTO mr_once (k, created_at) VALUES (?,?)", k, stamp())).changes === 1) {
      let r: T;
      try {
        r = await fn();
      } catch (e) {
        // Refused: nothing was saved, so the same form may be sent again. Any other error may have come after the save.
        if (e instanceof MrError || e instanceof BusyError) await run("DELETE FROM mr_once WHERE k=?", k).catch(() => {});
        else await run("UPDATE mr_once SET result=? WHERE k=?", FAILED, k).catch(() => {});
        throw e;
      }
      // Saved. If this last note fails, a repeat is told to look at the list: never saved twice.
      if (keep(r)) await run("UPDATE mr_once SET result=? WHERE k=?", JSON.stringify(r ?? null), k).catch(() => {});
      else await run("DELETE FROM mr_once WHERE k=?", k).catch(() => {});
      await run("DELETE FROM mr_once WHERE created_at < ?", stamp(3 * 86400e3)).catch(() => {});
      return r;
    }
    // The first one is still at work: wait for its answer. Gone: it was refused, so this one may try.
    for (;;) {
      const got = await val<string>("SELECT COALESCE(result, '') FROM mr_once WHERE k=?", k);
      if (got === undefined) break;
      if (got === FAILED) throw new UnsureError(UNSURE);
      if (got) return JSON.parse(got) as T;
      if (Date.now() > end) throw new UnsureError(UNSURE);
      await sleep(300);
    }
  }
}
