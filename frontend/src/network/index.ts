// The one place that picks the network adapter. Screens import `networkAdapter`
// from here and never a concrete implementation.
import { createLiveNetwork } from "./live";
import { createMockNetwork } from "./mock";
import { chooseNetwork } from "./select";
import type { NetworkAdapter } from "./types";

export const networkChoice = chooseNetwork({ networkUrl: __ROOT_ENV__.NETWORK_URL });

export const networkAdapter: NetworkAdapter =
  networkChoice.kind === "live" ? createLiveNetwork({ networkUrl: networkChoice.networkUrl }) : createMockNetwork({ delayMs: 400 });

export type * from "./types";
