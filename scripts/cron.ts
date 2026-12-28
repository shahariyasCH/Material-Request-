// Cron jobs, command line only.
//   npm run cron:weekly   → weekly report for each company (Fridays 8:00 Dubai = "0 4 * * 5" on a UTC server)
//   npm run cron:overdue  → one alert per overdue tool (daily; "0 4 * * *" on a UTC server is 8:00 Dubai)
//   npm run cron:auto     → one pass of every automatic reminder (the app also runs this itself every 15 minutes)
import { runAutomation } from "../lib/automation";
import { cronToolOverdue, cronWeeklyReport } from "../lib/report";
import { closeDb } from "../lib/db";

const job = process.argv[2];
const make = job === "weekly" ? cronWeeklyReport : job === "overdue" ? cronToolOverdue : job === "auto" ? () => runAutomation({ anyHour: true }) : null;
if (!make) {
  console.error("Usage: tsx scripts/cron.ts weekly|overdue|auto");
  process.exit(2);
}
async function main(fn: () => Promise<string[]>) {
  try {
    const out = await fn();
    console.log(out.length ? out.join("\n") : "Nothing to send.");
  } finally {
    await closeDb();
  }
}
main(make).catch((e) => {
  console.error(e);
  process.exit(1);
});
