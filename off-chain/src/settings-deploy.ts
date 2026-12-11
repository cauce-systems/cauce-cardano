import {
  launchParts,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  type SettingsParams,
} from "@contracts-library/meshjs";
import { txWaitMs } from "./wait.js";
import {
  deserializeAddress,
  type MeshWallet,
  type NetworkInput,
  resolveScriptHash,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";

import type { ChainProvider } from "./node.js";
import {
  type CauceSettings,
  cauceSettingsToData,
  LAUNCH_SETTINGS,
  readSettings,
  SETTINGS_TOKEN_NAME_HEX,
  settingsAddress,
} from "./settings.js";

// Launching our Settings instance (spec/settlement.md › Settings) with the
// ContractsLibrary `settings` contract. Each launch spends a fresh seed UTxO,
// so it is a new instance with its own policy, never the mandate wallet's.

/** Default delay between proposing a Settings change and applying it: 1 hour. */
export const DEFAULT_APPLY_DELAY_MS = 60 * 60 * 1000;

/**
 * The apply delay from `SETTINGS_APPLY_DELAY_MS`: unset or blank gives the
 * default; anything but a positive whole number of milliseconds is an error,
 * so a typo can't launch an instance whose changes apply at once.
 */
export function parseApplyDelayMs(raw: string | undefined): number {
  const value = (raw ?? "").trim();
  if (value === "") return DEFAULT_APPLY_DELAY_MS;
  const ms = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new Error(
      `SETTINGS_APPLY_DELAY_MS must be a positive whole number of milliseconds, got "${raw}"`,
    );
  }
  return ms;
}

export type SettingsDeployment = {
  txHash: string;
  /** Policy id = script hash of the instance: the validators' `settings_policy`. */
  settingsPolicy: string;
  settingsAddress: string;
  /** The key hash allowed to propose and apply changes (the deployer's). */
  adminKeyHash: string;
  applyDelayMs: number;
  seed: { txHash: string; outputIndex: number };
};

/** The lovelace in a UTxO. */
function lovelaceOf(u: UTxO): bigint {
  return BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

/**
 * Mint the Settings NFT with `current = settings` and lock it at the Settings
 * script address. The deployer's payment key becomes both the proposer and
 * the applier. Returns once the transaction is submitted; use
 * `waitForSettings` to see it land.
 */
export async function deploySettings(options: {
  wallet: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
  networkId: 0 | 1;
  settings?: CauceSettings;
  applyDelayMs?: number;
}): Promise<SettingsDeployment> {
  const { wallet, provider, network, networkId } = options;
  const settings = options.settings ?? LAUNCH_SETTINGS;
  const applyDelayMs = options.applyDelayMs ?? DEFAULT_APPLY_DELAY_MS;

  const changeAddress = await wallet.getChangeAddress();
  const adminKeyHash = deserializeAddress(changeAddress).pubKeyHash;
  if (!adminKeyHash) throw new Error("The deploying wallet needs a key address");

  // The seed: an ADA-only UTxO of the deployer. Spending it makes the policy
  // unique to this launch.
  const utxos = await wallet.getUtxos();
  const seed = utxos
    .filter((u) => u.output.amount.length === 1)
    .sort((a, b) => (lovelaceOf(b) > lovelaceOf(a) ? 1 : -1))[0];
  if (!seed) throw new Error("The deploying wallet has no ADA-only UTxO to use as the seed");

  const admin = { kind: "key" as const, hash: adminKeyHash };
  const params: SettingsParams = {
    seedUtxo: seed.input,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: applyDelayMs,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
  const script = settingsScript(params);
  const settingsPolicy = resolveScriptHash(script.code, script.version);

  const parts = launchParts({
    script,
    seedUtxo: seed,
    datum: { current: cauceSettingsToData(settings), next: null, nextApply: null },
    applyAuth: admin,
    networkId,
  });

  const builder = new TxBuilder({ network, provider });
  const { tx } = await builder.build(parts, { payer: wallet });
  const signed = await wallet.signTx(tx);
  const txHash = await wallet.submitTx(signed);

  return {
    txHash,
    settingsPolicy,
    settingsAddress: settingsAddress(settingsPolicy, networkId),
    adminKeyHash,
    applyDelayMs,
    seed: seed.input,
  };
}

/**
 * Read our Settings instance from the chain: the one UTxO at
 * `Script(settingsPolicy)` holding the NFT, decoded and bounds-checked the way
 * the validators do it (see `readSettings`).
 */
export async function fetchSettings(
  provider: ChainProvider,
  settingsPolicy: string,
  networkId: 0 | 1,
): Promise<{ utxo: UTxO; settings: CauceSettings }> {
  const address = settingsAddress(settingsPolicy, networkId);
  const utxos = await provider.fetchAddressUTxOs(
    address,
    settingsPolicy + SETTINGS_TOKEN_NAME_HEX,
  );
  return readSettings(utxos, settingsPolicy);
}

/** Poll until the Settings UTxO is visible, or throw after `timeoutMs`. */
export async function waitForSettings(
  provider: ChainProvider,
  settingsPolicy: string,
  networkId: 0 | 1,
  timeoutMs = txWaitMs(),
): Promise<{ utxo: UTxO; settings: CauceSettings }> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      return await fetchSettings(provider, settingsPolicy, networkId);
    } catch (err) {
      last = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(
    `The Settings UTxO of ${settingsPolicy} did not appear: ${
      last instanceof Error ? last.message : String(last)
    }`,
  );
}
