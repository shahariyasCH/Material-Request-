// Runs once when the server starts. Starts the automatic reminders (lib/automation.ts) every 15 minutes,
// so nothing outside the app (cron, Task Scheduler) is needed. Set MR_AUTOMATION=0 to switch it off (tests do).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  (await import("./lib/self-origin")).setSelfOrigin(); // saves answer in one trip on Hostinger
  if (process.env.MR_AUTOMATION === "0" || process.env.NEXT_PHASE === "phase-production-build") return;
  const g = globalThis as any;
  if (g.__mrAutomation) return;
  const { runAutomation } = await import("./lib/automation");
  const tick = async () => {
    try {
      const done = await runAutomation();
      if (done.length) console.log(`[automation] ${new Date().toISOString()}\n  ${done.join("\n  ")}`);
    } catch (e) {
      console.error("[automation] failed:", e);
    }
  };
  g.__mrAutomation = setInterval(() => void tick(), 15 * 60 * 1000);
  setTimeout(() => void tick(), 60 * 1000); // first pass a minute after start, once the app is up
}
