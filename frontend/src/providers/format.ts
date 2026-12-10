// How times read on the providers screen.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// "just now", "12 min ago", "3 h ago", then the date: "Dec 8, 14:02".
export function formatAgo(at: number, now: number): string {
  const d = now - at;
  if (d < MINUTE) return "just now";
  if (d < HOUR) return `${Math.floor(d / MINUTE)} min ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)} h ago`;
  return formatDateTime(at);
}

// "in 10 h", "in 3 days", or "expired".
export function formatExpiry(expiry: number, now: number): string {
  const d = expiry - now;
  if (d <= 0) return "expired";
  if (d < HOUR) return `in ${Math.max(1, Math.floor(d / MINUTE))} min`;
  if (d < DAY) return `in ${Math.floor(d / HOUR)} h`;
  const days = Math.floor(d / DAY);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}

export function formatDateTime(at: number): string {
  return new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

// "3f9c…a1#0": a tab's id, short enough for a table cell.
export function shortTab(ref: { txHash: string; index: number }): string {
  return `${ref.txHash.slice(0, 6)}…${ref.txHash.slice(-4)}#${ref.index}`;
}
