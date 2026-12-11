import { existsSync } from "node:fs";

import { MeshWallet } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { type ChainEnv, createProvider, resolveNetwork } from "./node.js";
import { deploySettings, fetchSettings, waitForSettings } from "./settings-deploy.js";
import { LAUNCH_SETTINGS, SETTINGS_TOKEN_NAME_HEX, settingsAddress } from "./settings.js";

// Against a running devnet: launch a Settings instance with the launch values
// and read it back from the chain. Runs when the .env seam names a devnet
// (INDEXER_URL and its faucet, YACI_ADMIN_URL), as in `just test` with
// yaci-devkit installed or after `just -f devnet/Justfile dev`. Skips
// otherwise, so CI without a devnet stays green.
//
// With SETTINGS_POLICY set, it also checks that deployed instance.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
const deployedPolicy = (process.env.SETTINGS_POLICY ?? "").trim();
const onDevnet = indexerUrl !== "" && adminUrl !== "";

describe.runIf(onDevnet)("Settings instance on the devnet", () => {
  it(
    "a launched Settings UTxO sits at Script(settings_policy) with one NFT and the launch values",
    async () => {
      const env: ChainEnv = {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: MeshWallet.brew() as string[],
      };
      const provider = createProvider(env.provider);
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words: env.mnemonic },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      await (provider as { addressTopup(a: string, ada: string): Promise<unknown> })
        .addressTopup(address, "50");
      for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }

      const deployment = await deploySettings({
        wallet,
        provider,
        network: await resolveNetwork(env, provider),
        networkId: 0,
        applyDelayMs: 4_000,
      });
      const { utxo, settings } = await waitForSettings(provider, deployment.settingsPolicy, 0);

      expect(utxo.output.address).toBe(settingsAddress(deployment.settingsPolicy, 0));
      const nft = utxo.output.amount.find(
        (a) => a.unit === deployment.settingsPolicy + SETTINGS_TOKEN_NAME_HEX,
      );
      expect(nft?.quantity).toBe("1");
      expect(settings).toEqual(LAUNCH_SETTINGS);
    },
    180_000,
  );

  it.runIf(deployedPolicy !== "")(
    "the deployed instance named by SETTINGS_POLICY holds the launch values",
    async () => {
      const provider = createProvider({ kind: "yaci", url: indexerUrl, adminUrl });
      const { settings } = await fetchSettings(provider, deployedPolicy, 0);
      expect(settings).toEqual(LAUNCH_SETTINGS);
    },
    30_000,
  );
});

describe.skipIf(onDevnet)("Settings instance on the devnet", () => {
  it.skip("needs a devnet (INDEXER_URL and YACI_ADMIN_URL in ../.env)", () => {});
});
