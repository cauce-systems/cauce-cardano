import { existsSync, readFileSync } from "node:fs";

import { parse } from "dotenv";

import { demeterUrl, type Network, type ProviderConfig } from "../src/node.js";

// Where the bench reads its chain and its keys. The chain comes from the
// shared ../.env (the connection seam: a devnet when INDEXER_URL is set). The
// mnemonic comes only from this component's gitignored .env.local: never from
// the process environment or the command line, so it can't leak into shell
// history or a process listing.

export type BenchConfig = {
  network: Network;
  networkId: 0 | 1;
  /** "devnet" when a local devnet is named, else the public network. */
  label: Network | "devnet";
  provider: ProviderConfig | null;
  /** Null: generate a throwaway one for this session (always on a devnet). */
  mnemonic: string[] | null;
  /** What's missing to reach the chain or sign, in words; empty when ready. */
  missing: string[];
  /** Where a transaction can be seen, for a hash. */
  explorer: (txHash: string) => string;
};

function readEnvFile(path: string): Record<string, string> {
  return existsSync(path) ? parse(readFileSync(path)) : {};
}

const NETWORKS: Network[] = ["preview", "preprod", "mainnet"];

/**
 * Resolve the bench's configuration from `rootEnvPath` (../.env) and
 * `secretsPath` (.env.local). Throws on mainnet: the bench is for test
 * networks only.
 */
export function resolveBenchConfig(rootEnvPath = "../.env", secretsPath = ".env.local"): BenchConfig {
  return benchConfigFrom(readEnvFile(rootEnvPath), readEnvFile(secretsPath));
}

/** The same, from the two files' contents: `root` (../.env) and `secrets` (.env.local). */
export function benchConfigFrom(root: Record<string, string | undefined>, secrets: Record<string, string | undefined>): BenchConfig {
  const network = ((root.CARDANO_NETWORK ?? "").trim() || "preprod") as Network;
  if (network === "mainnet") {
    throw new Error("The bench refuses mainnet: it signs with test keys. Set CARDANO_NETWORK to preprod or preview.");
  }
  if (!NETWORKS.includes(network)) throw new Error(`CARDANO_NETWORK must be preprod or preview, got "${network}"`);

  const words = (secrets.MNEMONIC ?? "").trim();
  const mnemonic = words ? words.split(/\s+/) : null;
  const indexer = (root.INDEXER_URL ?? "").trim();
  const missing: string[] = [];

  if (indexer) {
    const adminUrl = (root.YACI_ADMIN_URL ?? "").trim() || undefined;
    if (!adminUrl) missing.push("YACI_ADMIN_URL in ../.env (the devnet's faucet): restart the devnet with `just -f devnet/Justfile dev`");
    const base = indexer.endsWith("/") ? indexer : `${indexer}/`;
    return {
      network,
      networkId: 0,
      label: "devnet",
      provider: { kind: "yaci", url: indexer, adminUrl },
      // A devnet gets a throwaway wallet: the preprod mnemonic stays out of it.
      mnemonic: null,
      missing,
      explorer: (txHash) => `${base}txs/${txHash}`,
    };
  }

  const apiKey = (secrets.DEMETER_API_KEY ?? "").trim();
  if (!apiKey) {
    missing.push(
      "A chain to talk to: start a devnet (`just -f devnet/Justfile dev`), or put DEMETER_API_KEY in off-chain/.env.local for " + network,
    );
  }
  if (!mnemonic) missing.push(`MNEMONIC in off-chain/.env.local: a throwaway ${network} wallet (see bench/README.md)`);
  return {
    network,
    networkId: 0,
    label: network,
    provider: apiKey ? { kind: "blockfrost", url: demeterUrl(network, apiKey) } : null,
    mnemonic,
    missing,
    explorer: (txHash) => `https://${network}.cardanoscan.io/transaction/${txHash}`,
  };
}
