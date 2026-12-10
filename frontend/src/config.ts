// Decides how the dashboard reads the chain. Pure, so it is unit-tested.
//
// Order of preference (AGENTS.md golden rule 3: react to which keys are set):
//   1. INDEXER_URL in ../.env  → the local devnet's Blockfrost-compatible API
//   2. VITE_BLOCKFROST_PROJECT_ID in .env.local → Blockfrost
//   3. nothing                 → Koios, which needs no key

export type Network = "preprod" | "preview" | "mainnet";

// What the dashboard is actually reading: a public network, or a local devnet.
export type ChainLabel = Network | "devnet";

export type Provider =
  | { kind: "devnet"; url: string }
  | { kind: "blockfrost"; url: string; projectId: string }
  | { kind: "koios"; url: string };

export interface ChainConfig {
  network: Network;
  provider: Provider;
  // "devnet" when a local devnet answers, whatever CARDANO_NETWORK says.
  label: ChainLabel;
}

export interface RawEnv {
  CARDANO_NETWORK?: string;
  INDEXER_URL?: string;
  VITE_BLOCKFROST_PROJECT_ID?: string;
}

const NETWORKS: readonly Network[] = ["preprod", "preview", "mainnet"];

const KOIOS: Record<Network, string> = {
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
  mainnet: "https://api.koios.rest/api/v1",
};

const BLOCKFROST: Record<Network, string> = {
  preprod: "https://cardano-preprod.blockfrost.io/api/v0",
  preview: "https://cardano-preview.blockfrost.io/api/v0",
  mainnet: "https://cardano-mainnet.blockfrost.io/api/v0",
};

export function resolveChainConfig(env: RawEnv): ChainConfig {
  const raw = (env.CARDANO_NETWORK ?? "").trim() || "preprod";
  if (!NETWORKS.includes(raw as Network)) {
    throw new Error(
      `CARDANO_NETWORK must be one of ${NETWORKS.join(", ")}; got "${raw}"`,
    );
  }
  const network = raw as Network;

  const indexer = (env.INDEXER_URL ?? "").trim();
  if (indexer) {
    return { network, label: "devnet", provider: { kind: "devnet", url: indexer } };
  }

  const projectId = (env.VITE_BLOCKFROST_PROJECT_ID ?? "").trim();
  if (projectId) {
    return {
      network,
      label: network,
      provider: { kind: "blockfrost", url: BLOCKFROST[network], projectId },
    };
  }

  return { network, label: network, provider: { kind: "koios", url: KOIOS[network] } };
}
