// All times are Dubai time (UTC+4, no daylight saving), worked out in code and passed into SQL,
// so the server's own time zone (UTC on most hosts) never matters.
const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000;

function dubaiDate(d: Date = new Date()): Date {
  return new Date(d.getTime() + DUBAI_OFFSET_MS);
}

/** "YYYY-MM-DD HH:MM:SS" in Dubai time. */
export function now(d: Date = new Date()): string {
  return dubaiDate(d).toISOString().slice(0, 19).replace("T", " ");
}

/** "YYYY-MM-DD" in Dubai time. */
export function today(d: Date = new Date()): string {
  return dubaiDate(d).toISOString().slice(0, 10);
}

export function year(d: Date = new Date()): number {
  return dubaiDate(d).getUTCFullYear();
}

/** Dubai date N days from today, "YYYY-MM-DD". */
export function daysFromToday(n: number): string {
  return today(new Date(Date.now() + n * 86400000));
}

/** Dubai timestamp N days ago. */
export function daysAgo(n: number): string {
  return now(new Date(Date.now() - n * 86400000));
}

export function fmtDate(s?: string | null): string {
  if (!s) return "";
  const [d] = s.split(/[ T]/);
  const [y, m, day] = d.split("-");
  if (!m) return s;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(day)} ${months[Number(m) - 1]} ${y}`;
}

export function fmtDateTime(s?: string | null): string {
  if (!s) return "";
  const t = s.split(" ")[1] || s.split("T")[1];
  return t ? `${fmtDate(s)} ${t.slice(0, 5)}` : fmtDate(s);
}
