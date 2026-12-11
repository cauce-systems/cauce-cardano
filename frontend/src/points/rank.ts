import type { LeaderboardEntry } from "./types";

// Most points first, ties share a rank (then by address, so the order is
// stable). Holders with nothing, and the addresses in `exclude` (the
// settlement script, where points wait inside open orders), are left out.
// Same rule as off-chain/src/points.ts › rankHolders; components don't import
// each other (AGENTS.md golden rule 5), so it lives here too.
export function rankHolders(holders: readonly { address: string; quantity: string }[], exclude: readonly string[] = []): LeaderboardEntry[] {
  const sorted = holders
    .filter((h) => !exclude.includes(h.address) && !isScriptAddress(h.address))
    .map((h) => ({ address: h.address, points: BigInt(h.quantity) }))
    .filter((h) => h.points > 0n)
    .sort((a, b) => (a.points === b.points ? a.address.localeCompare(b.address) : a.points > b.points ? -1 : 1));
  const ranked: LeaderboardEntry[] = [];
  sorted.forEach((h, i) => {
    const rank = i > 0 && sorted[i - 1].points === h.points ? ranked[i - 1].rank : i + 1;
    ranked.push({ rank, ...h });
  });
  return ranked;
}

// A Shelley address that pays a script: header type 1, 3, 5 or 7, the first
// bech32 character after "addr1" / "addr_test1" being z, x, 2 or w. Buyers are
// key addresses; points at the settlement script sit inside open orders.
export function isScriptAddress(address: string): boolean {
  const m = /^addr(?:_test)?1(.)/.exec(address);
  return m !== null && "zx2w".includes(m[1]);
}

// addr_test1qpemals…cte: enough to tell holders apart in a table.
export function shortAddress(address: string): string {
  return address.length <= 24 ? address : `${address.slice(0, 14)}…${address.slice(-6)}`;
}
