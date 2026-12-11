// The one place that picks the providers adapter. Screens import
// `providersAdapter` from here and never a concrete implementation.
//
// Today: the mock, since the API gateway (#21) and the tab contract (#10)
// aren't on preprod yet. When the real adapter lands, choose it here (e.g.
// when the gateway's URL is set and the blueprint has settlement.settlement.spend)
// and keep the mock as the fallback, so the screen degrades instead of
// breaking (golden rule 2).
import { createMockProviders } from "./mock";
import type { ProvidersAdapter } from "./types";

export const providersAdapter: ProvidersAdapter = createMockProviders({ delayMs: 400 });

export * from "./errors";
export * from "./format";
export * from "./math";
export { EXPIRING_SOON_MS, RECENT_LIMIT } from "./types";
export type * from "./types";
