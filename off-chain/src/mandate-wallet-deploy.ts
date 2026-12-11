import {
  type Credential,
  launchParts,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  walletConfigToData,
  walletDatumToData,
  walletMintParts,
} from "@contracts-library/meshjs";
import { txWaitMs } from "./wait.js";
import {
  type Data,
  deserializeAddress,
  deserializeDatum,
  type MeshWallet,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  resolveScriptHash,
  resolveTxHash,
  serializeData,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";

import { DEFAULT_APPLY_DELAY_MS } from "./settings-deploy.js";
import { openedTab, openTabFromMandateParts, type SettlementDeployment, TAB_RESERVE, type TabDatum, tabDatumToData } from "./settlement.js";
import type { ChainProvider } from "./node.js";
import {
  continuationOf,
  initialMandateDatum,
  lovelaceOf,
  lockOrderParts,
  lockWindow,
  type MandateCaps,
  type MandateScripts,
  mandateScripts,
  MANDATE_TOKEN_NAME_HEX,
  type OrderDatum,
  orderDatumToData,
  paymentCredentialOf,
  scriptList,
} from "./mandate-wallet.js";

// Launching the agent's mandate wallet and locking orders from it (Node:
// builds and submits). The composition lives in src/mandate-wallet.ts.
//
// Two transactions launch a wallet, both paid and signed by the owner:
//   1. the wallet's own Settings instance, whose `current` is the wallet's
//      signer floor `WalletConfig { members: [agent], threshold: 1 }`. A new
//      seed gives a new policy, never our Cauce Settings (#12);
//   2. the wallet: mint its NFT, write the initial datum, register the three
//      spender scripts (each takes the ledger's stake deposit) and put the
//      owner's money in. The library's mint output holds a fixed 1.5 ADA,
//      below the minimum for a datum listing three scripts (1.52 ADA on the
//      devnet), so the output is replaced by one holding the whole fund. Later
//      top-ups go through the library's `walletDepositParts` (deposits are
//      open: the wallet has no depositor scripts).
// The owner is the wallet's admin (it can change the scripts or close the
// wallet and take everything back) and the Settings administrator (it can
// change the signer). The agent can only spend, within the scripts' limits.

/** Everything needed to find and spend a launched mandate wallet. */
export type MandateWallet = {
  networkId: 0 | 1;
  caps: MandateCaps;
  ownerKeyHash: string;
  agentKeyHash: string;
  settlementHash: string;
  /** The wallet's own Settings instance. */
  settingsPolicy: string;
  settingsAddress: string;
  walletScript: PlutusScript;
  /** = the wallet NFT's policy id and the wallet address's payment credential. */
  walletHash: string;
  walletAddress: string;
  scripts: MandateScripts;
  /** The payment credentials the wallet may pay, besides itself. */
  allowed: Credential[];
};

export type TxStats = {
  txHash: string;
  signedHash: string;
  /** Size of the signed transaction, bytes (the ledger's limit is 16 384). */
  size: number;
  fee: bigint;
  exUnits: { mem: bigint; steps: bigint };
  redeemers: number;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Build, sign with the payer and submit. */
export async function submitParts(options: {
  parts: PartEntry[];
  payer: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
}): Promise<TxStats> {
  const builder = new TxBuilder({ network: options.network, provider: options.provider });
  const built = await builder.build(options.parts, { payer: options.payer });
  // Signing and submitting through the built transaction clears the shared
  // UTxO cache, so the next build doesn't see what this one spent.
  await built.sign();
  await built.submit().catch((error: unknown) => {
    // Surface the ledger's reason, which MeshJS keeps in `cause`.
    const cause = (error as { cause?: unknown }).cause;
    const reason = cause instanceof Error ? cause.message : JSON.stringify(cause ?? "");
    throw new Error(`${(error as Error).message} Ledger: ${reason}`, { cause: error });
  });
  const signed = built.signedTx;
  if (!signed) throw new Error("The transaction is missing a signature");
  return {
    txHash: built.txHash,
    signedHash: resolveTxHash(signed),
    size: signed.length / 2,
    fee: built.fee,
    exUnits: built.exUnits,
    redeemers: built.redeemers.length,
  };
}

/** Poll until an output of `txHash` holding `unit` shows up at `address`. */
export async function waitForOutput(
  provider: ChainProvider,
  address: string,
  txHash: string,
  unit?: string,
  timeoutMs = txWaitMs(),
): Promise<UTxO> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const utxos = await provider.fetchAddressUTxOs(address, unit).catch(() => [] as UTxO[]);
    const found = utxos.find((u) => u.input.txHash === txHash);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`No output of ${txHash} at ${address} yet`);
    await sleep(1_000);
  }
}

/** The owner's largest ADA-only UTxO, to seed a one-shot mint. */
async function pickSeed(wallet: MeshWallet): Promise<UTxO> {
  const seed = (await wallet.getUtxos())
    .filter((u) => u.output.amount.length === 1)
    .sort((a, b) => (lovelaceOf(b) > lovelaceOf(a) ? 1 : -1))[0];
  if (!seed) throw new Error("The owner has no ADA-only UTxO to use as a seed");
  return seed;
}

/**
 * Launch a mandate wallet: its Settings, then the wallet with its three
 * spender scripts holding `fund` lovelace. Waits for each transaction.
 *
 * `agentAddress` is where the agent's change goes when it pays a lock's fee:
 * its payment credential is allow-listed next to the settlement script (#7).
 * `extraAllowed` adds more payment credentials (none in the demo).
 */
export async function launchMandateWallet(options: {
  owner: MeshWallet;
  agentAddress: string;
  provider: ChainProvider;
  network: NetworkInput;
  networkId: 0 | 1;
  caps: MandateCaps;
  settlementHash: string;
  fund: bigint;
  extraAllowed?: Credential[];
  applyDelayMs?: number;
}): Promise<{ wallet: MandateWallet; txs: { settings: TxStats; mint: TxStats } }> {
  if (options.fund < 2_000_000n) throw new Error("Fund the wallet with at least 2 ADA");
  const { owner, provider, network, networkId } = options;
  const ownerAddress = await owner.getChangeAddress();
  const ownerKeyHash = deserializeAddress(ownerAddress).pubKeyHash;
  if (!ownerKeyHash) throw new Error("The owner needs a key address");
  const agent = paymentCredentialOf(options.agentAddress);
  if (agent.kind !== "key") throw new Error("The agent needs a key address");
  const admin: Credential = { kind: "key", hash: ownerKeyHash };

  // 1. The wallet's own Settings instance.
  const settingsSeed = await pickSeed(owner);
  const settings = settingsScript({
    seedUtxo: settingsSeed.input,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: options.applyDelayMs ?? DEFAULT_APPLY_DELAY_MS,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const settingsPolicy = resolveScriptHash(settings.code, settings.version);
  const settingsAddress = settingsScriptAddress(settings, networkId);
  const settingsTx = await submitParts({
    parts: launchParts({
      script: settings,
      seedUtxo: settingsSeed,
      datum: {
        current: walletConfigToData({ members: [agent.hash], threshold: 1 }),
        next: null,
        nextApply: null,
      },
      applyAuth: admin,
      networkId,
    }),
    payer: owner,
    provider,
    network,
  });
  await waitForOutput(provider, settingsAddress, settingsTx.txHash);
  await waitForOutput(provider, ownerAddress, settingsTx.txHash);

  // 2. The wallet.
  const walletSeed = await pickSeed(owner);
  const walletScript = smartWalletScript({
    seedUtxo: walletSeed.input,
    settingsPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: MANDATE_TOKEN_NAME_HEX,
    admin,
  });
  const walletHash = resolveScriptHash(walletScript.code, walletScript.version);
  const walletAddress = smartWalletScriptAddress(walletScript, networkId);
  const extraAllowed = [agent, ...(options.extraAllowed ?? [])];
  const scripts = mandateScripts({
    walletHash,
    caps: options.caps,
    settlementHash: options.settlementHash,
    extraAllowed,
  });
  const nft = walletHash + MANDATE_TOKEN_NAME_HEX;
  const mintParts = walletMintParts({
    script: walletScript,
    walletTokenName: MANDATE_TOKEN_NAME_HEX,
    seedUtxo: walletSeed,
    datum: initialMandateDatum(scripts),
    admin,
    registerScripts: scriptList(scripts),
    networkId,
  });
  // The library's last part is the wallet output (label "wallet", which the
  // mint redeemer points at); replace it with one holding the fund.
  mintParts[mintParts.length - 1] = output({
    label: "wallet",
    address: walletAddress,
    value: { lovelace: options.fund, [nft]: 1n },
    datum: { type: "inline", data: walletDatumToData(initialMandateDatum(scripts)) },
  });
  const mintTx = await submitParts({ parts: mintParts, payer: owner, provider, network });
  await waitForOutput(provider, walletAddress, mintTx.txHash, nft);
  await waitForOutput(provider, ownerAddress, mintTx.txHash);

  return {
    wallet: {
      networkId,
      caps: options.caps,
      ownerKeyHash,
      agentKeyHash: agent.hash,
      settlementHash: options.settlementHash,
      settingsPolicy,
      settingsAddress,
      walletScript,
      walletHash,
      walletAddress,
      scripts,
      allowed: [{ kind: "script", hash: options.settlementHash }, ...extraAllowed],
    },
    txs: { settings: settingsTx, mint: mintTx },
  };
}

/** The wallet UTxO (the one holding its NFT) and its Settings UTxO. */
export async function fetchMandate(
  provider: ChainProvider,
  wallet: MandateWallet,
): Promise<{ walletUtxo: UTxO; settingsUtxo: UTxO }> {
  const nft = wallet.walletHash + MANDATE_TOKEN_NAME_HEX;
  const [walletUtxos, settingsUtxos] = await Promise.all([
    provider.fetchAddressUTxOs(wallet.walletAddress, nft),
    provider.fetchAddressUTxOs(wallet.settingsAddress, wallet.settingsPolicy + SETTINGS_TOKEN_NAME),
  ]);
  if (walletUtxos.length !== 1) throw new Error(`Expected one wallet UTxO, found ${walletUtxos.length}`);
  if (settingsUtxos.length !== 1) {
    throw new Error(`Expected one wallet Settings UTxO, found ${settingsUtxos.length}`);
  }
  return { walletUtxo: inlineOnly(walletUtxos[0]), settingsUtxo: inlineOnly(settingsUtxos[0]) };
}

/**
 * Drop the `dataHash` of a UTxO that holds an inline datum. Yaci Store's
 * address endpoint reports a `data_hash` for inline datums that is not the
 * hash of the datum it returns, and MeshJS refuses to spend such a UTxO. The
 * inline datum is what the ledger and the scripts see.
 */
export function inlineOnly(utxo: UTxO): UTxO {
  if (!utxo.output.plutusData || !utxo.output.dataHash) return utxo;
  const { dataHash: _ignored, ...output } = utxo.output;
  return { ...utxo, output };
}

/**
 * A validity window inside the current period, waiting for the next period
 * when the current one is about to end (#14).
 */
export async function nextLockWindow(
  periodMs: number,
  options?: Parameters<typeof lockWindow>[2],
): Promise<{ from: number; until: number; waitedMs: number }> {
  let waitedMs = 0;
  for (;;) {
    const window = lockWindow(Date.now(), periodMs, options);
    if ("from" in window) return { ...window, waitedMs };
    await sleep(window.waitMs);
    waitedMs += window.waitMs;
  }
}

/**
 * Lock an order from the mandate wallet: pay `lovelace` into the settlement
 * script with an inline `Order` datum. The agent signs and pays the fee.
 * Returns once the lock has landed and has been checked (see `checkLock`).
 */
export async function lockOrderFromMandate(options: {
  wallet: MandateWallet;
  agent: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
  settlementAddress: string;
  order: OrderDatum;
  lovelace: bigint;
  /** Validity window options (see `lockWindow`). A shorter `ttlMs` suits a chain with a short time horizon. */
  window?: Parameters<typeof lockWindow>[2];
}): Promise<TxStats & { waitedMs: number; landedTxHash: string }> {
  const { wallet, provider } = options;
  const { from, until, waitedMs } = await nextLockWindow(wallet.caps.periodMs, options.window);
  const { walletUtxo, settingsUtxo } = await fetchMandate(provider, wallet);
  const params = {
    walletScript: wallet.walletScript,
    walletUtxo,
    walletSettingsUtxo: settingsUtxo,
    scripts: wallet.scripts,
    caps: wallet.caps,
    agentKeyHash: wallet.agentKeyHash,
    from,
    until,
  };
  const parts = lockOrderParts({
    ...params,
    settlementAddress: options.settlementAddress,
    order: options.order,
    lovelace: options.lovelace,
  });
  const orderData = orderDatumToData(options.order);
  const expected = continuationOf({
    ...params,
    payout: { address: options.settlementAddress, lovelace: options.lovelace, datum: orderData },
  });
  const stats = await submitParts({ parts, payer: options.agent, provider, network: options.network });
  const landed = await waitForWalletMove(provider, wallet, walletUtxo);
  await checkLock(provider, {
    landed,
    expected,
    settlementAddress: options.settlementAddress,
    lovelace: options.lovelace,
    orderData,
    waitMs: txWaitMs(),
  });
  return { ...stats, waitedMs, landedTxHash: landed.input.txHash };
}

/**
 * Open a prepaid tab from the mandate wallet (spec/settlement.md › Open (Tab)):
 * the wallet pays `TAB_RESERVE + balance` into the settlement script with a
 * `Tab` datum whose `tab_id` is the wallet UTxO it spends. The agent signs; the
 * wallet's caps apply. Returns once the tab has landed and been checked.
 */
export async function openTabFromMandate(options: {
  wallet: MandateWallet;
  agent: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
  deployment: SettlementDeployment;
  /** The human owner's key address: gets the unclaimed balance at close. */
  owner: string;
  /** The ed25519 key that signs this tab's vouchers (hex, 32 bytes). */
  agentVkey: string;
  payee: string;
  balance: bigint;
  /** POSIX ms. */
  expiry: bigint;
  window?: Parameters<typeof lockWindow>[2];
}): Promise<TxStats & { tabId: { txHash: string; outputIndex: number }; landedTxHash: string; tab: TabDatum }> {
  const { wallet, provider } = options;
  const { from, until } = await nextLockWindow(wallet.caps.periodMs, options.window);
  const { walletUtxo, settingsUtxo } = await fetchMandate(provider, wallet);
  const params = {
    walletScript: wallet.walletScript,
    walletUtxo,
    walletSettingsUtxo: settingsUtxo,
    scripts: wallet.scripts,
    caps: wallet.caps,
    agentKeyHash: wallet.agentKeyHash,
    from,
    until,
  };
  const parts = openTabFromMandateParts({
    ...params,
    deployment: options.deployment,
    owner: options.owner,
    agentVkey: options.agentVkey,
    payee: options.payee,
    balance: options.balance,
    expiry: options.expiry,
  });
  const lovelace = TAB_RESERVE + options.balance;
  const tab = openedTab({ walletUtxo, owner: options.owner, agentVkey: options.agentVkey, payee: options.payee, expiry: options.expiry });
  const expected = continuationOf({
    ...params,
    payout: { address: options.deployment.settlementAddress, lovelace, datum: tabDatumToData(tab) },
  });
  const stats = await submitParts({ parts, payer: options.agent, provider, network: options.network });
  const landed = await waitForWalletMove(provider, wallet, walletUtxo);
  await checkLock(provider, {
    landed,
    expected,
    settlementAddress: options.deployment.settlementAddress,
    lovelace,
    orderData: tabDatumToData(tab),
    waitMs: txWaitMs(),
  });
  return { ...stats, tabId: { txHash: walletUtxo.input.txHash, outputIndex: walletUtxo.input.outputIndex }, landedTxHash: landed.input.txHash, tab };
}

/** Whether two inline datums (CBOR hex) hold the same data, whatever the encoding. */
export function sameData(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  const json = (cbor: string) =>
    JSON.stringify(deserializeDatum(cbor), (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  return json(a) === json(b);
}

/**
 * Check that the wallet moved the way our lock said: the new wallet UTxO holds
 * exactly the lovelace and the NFT we built, with our datum (so our period
 * state), and the same transaction made a settlement output holding exactly
 * `lovelace` with our `Order` datum. Throws otherwise, so a move by anything
 * but our lock never passes for it.
 */
export async function checkLock(
  provider: ChainProvider,
  c: {
    landed: UTxO;
    expected: ReturnType<typeof continuationOf>;
    settlementAddress: string;
    lovelace: bigint;
    orderData: Data;
    /** How long to keep looking for the settlement output (default: look once). */
    waitMs?: number;
  },
): Promise<void> {
  const amount = c.landed.output.amount;
  const exact =
    amount.length === 2 &&
    lovelaceOf(c.landed) === c.expected.lovelace &&
    amount.some((a) => a.unit === c.expected.nftUnit && a.quantity === "1");
  if (!exact) throw new Error("The new wallet UTxO doesn't hold the value the lock built");
  if (!sameData(c.landed.output.plutusData, serializeData(c.expected.datum))) {
    throw new Error("The new wallet UTxO doesn't carry the datum the lock built");
  }
  const txHash = c.landed.input.txHash;
  // The wallet's move can show before the settlement address's list does: the indexer answers
  // each address on its own. Look again until `waitMs` has passed.
  const until = Date.now() + (c.waitMs ?? 0);
  let locked: UTxO[] = [];
  for (;;) {
    locked = (await provider.fetchAddressUTxOs(c.settlementAddress)).filter(
      (u) =>
        u.input.txHash === txHash &&
        u.output.amount.length === 1 &&
        lovelaceOf(u) === c.lovelace &&
        sameData(u.output.plutusData, serializeData(c.orderData)),
    );
    if (locked.length > 0 || Date.now() >= until) break;
    await sleep(2_000);
  }
  if (locked.length !== 1) {
    throw new Error(`Expected one settlement output with our Order in ${txHash}, found ${locked.length}`);
  }
}

/**
 * Poll until the wallet UTxO is no longer `spent`, and return the new one.
 * Waits on the wallet's move rather than on a transaction hash: on the yano
 * devnet a lock is filed under another id than the hash of the bytes we
 * submitted (see the PR for #14; to confirm on preview in #15). Callers check
 * what the move did (`checkLock`).
 */
export async function waitForWalletMove(
  provider: ChainProvider,
  wallet: MandateWallet,
  spent: UTxO,
  timeoutMs = txWaitMs(),
): Promise<UTxO> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { walletUtxo } = await fetchMandate(provider, wallet).catch(() => ({ walletUtxo: spent }));
    if (
      walletUtxo.input.txHash !== spent.input.txHash ||
      walletUtxo.input.outputIndex !== spent.input.outputIndex
    ) {
      return walletUtxo;
    }
    if (Date.now() > deadline) throw new Error("The wallet UTxO has not moved yet");
    await sleep(1_000);
  }
}
