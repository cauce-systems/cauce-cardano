// The one place that picks the stores adapter. Screens import `storesAdapter`
// from here and never a concrete implementation.
//
// The real adapter (live.ts) runs when the root .env names the store seller and
// the relayer; otherwise the mock, labelled "Sample data" (golden rule 3).
import { createLiveStores } from "./live";
import { createMockStores } from "./mock";
import { chooseStores } from "./select";
import type { StoresAdapter } from "./types";

export const storesChoice = chooseStores({ storesUrl: __ROOT_ENV__.STORES_URL, relayerUrl: __ROOT_ENV__.RELAYER_URL });

export const storesAdapter: StoresAdapter =
  storesChoice.kind === "live"
    ? createLiveStores({ storesUrl: storesChoice.storesUrl, relayerUrl: storesChoice.relayerUrl })
    : createMockStores({ delayMs: 400 });

export { RECENT_LIMIT } from "./types";
export type * from "./types";
export * from "./usd";
