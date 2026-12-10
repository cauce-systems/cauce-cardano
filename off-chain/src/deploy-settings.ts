import { loadEnv, createWalletFromEnv, topupOnDevnet } from "./node.js";
import {
  DEFAULT_APPLY_DELAY_MS,
  deploySettings,
  fetchSettings,
  waitForSettings,
} from "./settings-deploy.js";
import { type CauceSettings, LAUNCH_SETTINGS } from "./settings.js";

// `just -f off-chain/Justfile deploy-settings`: launch our Settings instance
// with the launch values and print its `settings_policy`.
// `just -f off-chain/Justfile check-settings <policy>`: read one back.
//
// The chain comes from the .env seam (INDEXER_URL → local devnet, else
// Demeter). The deployer's MNEMONIC (off-chain/.env, gitignored) becomes the
// Settings administrator: keep it. SETTINGS_APPLY_DELAY_MS overrides the
// 1-hour delay between proposing and applying a change.

function show(s: CauceSettings): string {
  return [
    `pool_fee_bps=${s.poolFeeBps}`,
    `cauce_fee_bps=${s.cauceFeeBps}`,
    `max_order_price=${s.maxOrderPrice} lovelace`,
    `outside_cap=${s.outsideCap} lovelace`,
  ].join(", ");
}

async function main(): Promise<void> {
  const [command = "deploy", policyArg] = process.argv.slice(2);
  const loaded = loadEnv();
  if (!loaded.ok) {
    console.error("Set the following first (see .env.example):");
    for (const key of loaded.missing) console.error(`  - ${key}`);
    process.exit(1);
  }
  const { env } = loaded;
  const { wallet, provider, network } = await createWalletFromEnv({ env });

  if (command === "check") {
    if (!policyArg) throw new Error("Usage: check <settings_policy>");
    const { utxo, settings } = await fetchSettings(provider, policyArg, env.networkId);
    console.log(`Settings UTxO ${utxo.input.txHash}#${utxo.input.outputIndex}`);
    console.log(`  ${show(settings)}`);
    return;
  }

  const address = await wallet.getChangeAddress();
  if ((await wallet.getUtxos()).length === 0) {
    if (await topupOnDevnet(provider, address, "100")) {
      console.log(`Funded ${address} with 100 ADA from the devnet faucet.`);
      await new Promise((resolve) => setTimeout(resolve, 11_000)); // wallet UTxO cache: 10 s
    } else {
      throw new Error(`Fund ${address} first`);
    }
  }

  const applyDelayMs = Number(process.env.SETTINGS_APPLY_DELAY_MS ?? DEFAULT_APPLY_DELAY_MS);
  const deployment = await deploySettings({
    wallet,
    provider,
    network,
    networkId: env.networkId,
    settings: LAUNCH_SETTINGS,
    applyDelayMs,
  });
  console.log(`Submitted ${deployment.txHash}, waiting for it to land ...`);
  const { utxo, settings } = await waitForSettings(
    provider,
    deployment.settingsPolicy,
    env.networkId,
  );

  console.log("Settings instance launched:");
  console.log(`  tx               ${deployment.txHash}`);
  console.log(`  settings_policy  ${deployment.settingsPolicy}`);
  console.log(`  address          ${deployment.settingsAddress}`);
  console.log(`  utxo             ${utxo.input.txHash}#${utxo.input.outputIndex}`);
  console.log(`  admin key hash   ${deployment.adminKeyHash} (propose and apply)`);
  console.log(`  apply delay      ${deployment.applyDelayMs} ms`);
  console.log(`  current          ${show(settings)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
