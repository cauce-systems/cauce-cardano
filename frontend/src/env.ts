import { resolveChainConfig } from "./config";

// __ROOT_ENV__ carries CARDANO_NETWORK and INDEXER_URL from the shared ../.env
// (see vite.config.ts). VITE_* keys come from this component's .env.local.
export const chain = resolveChainConfig({
  ...__ROOT_ENV__,
  VITE_BLOCKFROST_PROJECT_ID: import.meta.env.VITE_BLOCKFROST_PROJECT_ID,
});

export const PROVIDER_LABEL = {
  devnet: "Local devnet",
  blockfrost: "Blockfrost",
  koios: "Koios",
} as const;
