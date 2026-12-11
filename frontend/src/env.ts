import { resolveChainConfig, type ChainConfig } from "./config";

// __ROOT_ENV__ carries CARDANO_NETWORK and INDEXER_URL from the shared ../.env
// (see vite.config.ts). VITE_* keys come from this component's .env.local.
function load(): { chain: ChainConfig; configError?: string } {
  const raw = {
    ...__ROOT_ENV__,
    VITE_BLOCKFROST_PROJECT_ID: import.meta.env.VITE_BLOCKFROST_PROJECT_ID,
  };
  try {
    return { chain: resolveChainConfig(raw) };
  } catch (e) {
    // Degrade instead of a blank page (AGENTS.md golden rule 3): fall back to
    // preprod and let the app say what's wrong.
    return {
      chain: resolveChainConfig({ ...raw, CARDANO_NETWORK: "preprod" }),
      configError: e instanceof Error ? e.message : String(e),
    };
  }
}

export const { chain, configError } = load();

export const PROVIDER_LABEL = {
  devnet: "Local devnet",
  blockfrost: "Blockfrost",
  koios: "Koios",
} as const;
