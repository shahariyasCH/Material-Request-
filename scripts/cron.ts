// Cron jobs, command line only.
//   npm run cron:weekly   → weekly report for each company (Fridays 8:00 Dubai = "0 4 * * 5" on a UTC server)
//   npm run cron:overdue  → one alert per overdue tool (daily; "0 4 * * *" on a UTC server is 8:00 Dubai)
import { cronToolOverdue, cronWeeklyReport } from "../lib/report";

const job = process.argv[2];
const out = job === "weekly" ? cronWeeklyReport() : job === "overdue" ? cronToolOverdue() : null;
if (!out) {
  console.error("Usage: tsx scripts/cron.ts weekly|overdue");
  process.exit(2);
}
console.log(out.length ? out.join("\n") : "Nothing to send.");
