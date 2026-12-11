// The one place that picks the pool adapter. Screens import `poolAdapter` from
// here and never a concrete implementation.
//
// Today: the mock, since the pool validator (#11) and its transactions (#20)
// aren't on preprod yet. `?mockBusy=2` in the URL makes the next two
// submissions lose the race for the pool UTxO, to see the retry and the Notice.
// When the chain adapter lands, choose it here (e.g. when the blueprint has
// pool.pool.spend and Settings names a pool address) and keep the mock as the
// fallback, so the screen degrades instead of breaking (golden rule 2).
import { createMockPool } from "./mock";
import type { PoolAdapter } from "./types";

function mockBusyFromUrl(): number {
  if (typeof window === "undefined") return 0;
  const n = Number(new URLSearchParams(window.location.search).get("mockBusy") ?? 0);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export const poolAdapter: PoolAdapter = createMockPool({ busy: mockBusyFromUrl(), buildMs: 900 });

// Known before the first read, so the app can offer the sample wallet.
export const poolSource: "sample" | "chain" = "sample";

export * from "./amounts";
export * from "./errors";
export * from "./math";
export * from "./retry";
export type * from "./types";
