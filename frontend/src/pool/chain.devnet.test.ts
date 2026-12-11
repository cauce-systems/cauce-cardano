// The chain adapter runs the PoolAdapter contract (adapterContract.ts) against
// a local devnet: real transactions, built by the off-chain library, signed by
// a CIP-30 wallet. Runs when INDEXER_URL and YACI_ADMIN_URL name a devnet (the
// ../.env seam, or the environment) and a blueprint was bundled; skips
// otherwise, so `just test` without a devnet stays green.
//
//   just -f devnet/Justfile dev        # in another terminal
//   just -f frontend/Justfile test
//
// The setup launches its own Settings and pool on the devnet (the off-chain
// library's Node helpers, as off-chain's own devnet test does), gives every
// test a fresh wallet funded from the faucet, and can make the pool busy.
// "Too small to mint a share" passes vacuously here: a fresh pool's share is
// worth exactly 1 lovelace, so every deposit mints (chain.test.ts covers it).
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { toTxUnspentOutput } from "@meshsdk/core-cst";
import { hasBundledBlueprint } from "cauce-cardano-off-chain";
import {
  type ChainEnv,
  type ChainProvider as NodeProvider,
  createProvider,
  deploySettings,
  launchCauce,
  resolveNetwork,
  waitForSettings,
} from "cauce-cardano-off-chain/node";
import { describe, vi } from "vitest";
import type { Cip30Api } from "../wallet/cip30";
import { poolAdapterContract } from "./adapterContract";
import { createChainPool } from "./chain";
import type { PoolAdapter } from "./types";

// The environment wins over ../.env, so a run can point at a devnet by hand.
const seam = existsSync("../.env") ? parseEnv(readFileSync("../.env", "utf8")) : {};
const indexerUrl = (process.env.INDEXER_URL || seam.INDEXER_URL || "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL || seam.YACI_ADMIN_URL || "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "" && hasBundledBlueprint();

// Real transactions: each test waits for blocks.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A CIP-30 wallet over a Mesh key wallet, as a browser extension would answer:
// UTxOs as CBOR, signTx returning a witness set. UTxOs are read through the
// provider each time, past MeshWallet's 10 s cache, so a share balance read
// right after a confirmation is current.
function cip30(wallet: MeshWallet, provider: NodeProvider): Cip30Api {
  return {
    getNetworkId: async () => 0,
    getUsedAddresses: async () => [await wallet.getChangeAddress()],
    getChangeAddress: () => wallet.getChangeAddress(),
    getBalance: async () => "00",
    getUtxos: async () =>
      (await provider.fetchAddressUTxOs(await wallet.getChangeAddress())).map((u) => toTxUnspentOutput(u).toCbor()),
    signTx: (tx, partial) => wallet.signTx(tx, partial ?? false, false),
    submitTx: (tx) => wallet.submitTx(tx),
  };
}

describe.runIf(onDevnet)("chain pool on the devnet", () => {
  let launched: Promise<{ adapter: PoolAdapter; provider: NodeProvider; makeBusy: () => Promise<void> }> | undefined;

  async function funded(provider: NodeProvider, ada: string): Promise<MeshWallet> {
    const w = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await w.init();
    const address = await w.getChangeAddress();
    await (provider as unknown as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(address, ada);
    for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) await sleep(1_000);
    return w;
  }

  // Settings, then share and pool, once for the whole contract.
  async function launch() {
    const env: ChainEnv = {
      network: "preview",
      networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: [],
    };
    const provider = createProvider(env.provider);
    const network = await resolveNetwork(env, provider);
    const launcher = await funded(provider, "200");
    const relayer = await funded(provider, "20");
    const settings = await deploySettings({ wallet: launcher, provider, network, networkId: 0, applyDelayMs: 60_000 });
    await waitForSettings(provider, settings.settingsPolicy, 0);
    await sleep(11_000); // MeshWallet's UTxO cache
    const { deployment } = await launchCauce({
      chain: { provider, network },
      launcher,
      networkId: 0,
      settingsPolicy: settings.settingsPolicy,
      relayer: deserializeAddress(await relayer.getChangeAddress()).pubKeyHash,
      treasury: serializeAddressObj(pubKeyAddress("ab".repeat(28)), 0),
      d0: 100n * ADA,
    });
    // Contention, for real: once armed, the adapter's next read of the pool
    // returns as usual, then a second wallet's deposit spends that pool UTxO
    // and confirms before the adapter goes on to build and submit.
    const rival = createChainPool({ deployment, provider, network, pollMs: 1_000 });
    let armed: Cip30Api | undefined;
    const racing = new Proxy(provider, {
      get(target, key, receiver) {
        if (key !== "fetchAddressUTxOs") return Reflect.get(target, key, receiver);
        return async (address: string) => {
          const utxos = await target.fetchAddressUTxOs(address);
          if (address === deployment.poolAddress && armed) {
            const wallet = armed;
            armed = undefined;
            const { txHash } = await rival.deposit(5n * ADA, wallet);
            await rival.awaitConfirmation(txHash);
          }
          return utxos;
        };
      },
    });
    const adapter = createChainPool({ deployment, provider: racing, network, pollMs: 1_000 });
    const makeBusy = async () => {
      armed = cip30(await funded(provider, "50"), provider);
    };
    return { adapter, provider, makeBusy };
  }

  poolAdapterContract("chain (devnet)", async () => {
    launched ??= launch();
    const { adapter, provider, makeBusy } = await launched;
    // The contract wants at least 1,000 ADA and no shares: a fresh wallet each time.
    const wallet = cip30(await funded(provider, "1100"), provider);
    return { adapter, wallet, makeBusy };
  });
});
