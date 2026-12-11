// The one place that picks the providers adapter. Screens import
// `providersAdapter` from here and never a concrete implementation.
//
// The real adapter (gateway.ts) runs when the root .env names a gateway and
// the blueprint has the settlement validator; otherwise the mock, labelled
// "Sample data", so the screen degrades instead of breaking (golden rule 2).
import { chain } from "../env";
import { readerFor } from "./chain/reader";
import { createGatewayProviders } from "./gateway";
import { createMockProviders } from "./mock";
import { chooseProviders } from "./select";
import type { ProvidersAdapter } from "./types";

export const providersChoice = chooseProviders({ gatewayUrl: __ROOT_ENV__.GATEWAY_URL, blueprintTitles: __BLUEPRINT_TITLES__ });

export const providersAdapter: ProvidersAdapter =
  providersChoice.kind === "gateway"
    ? createGatewayProviders({ gatewayUrl: providersChoice.gatewayUrl, reader: readerFor(chain.provider), chainLabel: chain.label })
    : createMockProviders({ delayMs: 400 });

export * from "./errors";
export * from "./format";
export * from "./math";
export { EXPIRING_SOON_MS, RECENT_LIMIT } from "./types";
export type * from "./types";
