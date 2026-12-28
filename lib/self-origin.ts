// After a save, Next.js draws the next page by calling the app's own address. Under Hostinger's LiteSpeed
// launcher (lsnode) the app has no local port, so that call failed after a long wait on every button
// ("failed to get redirect response" in the log). There, call the public address (APP_URL) instead.
// MR_SELF_ORIGIN sets it by hand anywhere.
export function setSelfOrigin() {
  const lsnode = /lsnode/i.test(process.title) || process.argv.some((a) => /lsnode/i.test(a));
  const self = process.env.MR_SELF_ORIGIN || (lsnode && process.env.APP_URL ? process.env.APP_URL : "");
  if (!self) return;
  try {
    process.env.__NEXT_PRIVATE_ORIGIN = new URL(self).origin;
  } catch {
    console.error(`[start] MR_SELF_ORIGIN/APP_URL is not a web address: ${self}`);
  }
}
