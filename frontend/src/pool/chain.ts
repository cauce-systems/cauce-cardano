// The pool on chain: a PoolAdapter that reads the pool and Settings UTxOs
// through the dashboard's provider (config.ts) and builds deposits and
// redemptions with the off-chain library's transaction parts (D-02), paid and
// signed by the person's CIP-30 wallet. See README.md in this folder.
import {
  BlockfrostProvider,
  KoiosProvider,
  type NetworkInput,
  toMeshUtxo,
  TxBuilder,
  TxBuildError,
  TxPlanError,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import {
  type CauceDeployment,
  depositParts,
  lovelaceOf,
  type PoolState as ChainPool,
  readPool,
  readSettings,
  redeemParts,
  SHARE_TOKEN_NAME_HEX,
  settingsAddress,
} from "cauce-cardano-off-chain";
import type { Network, Provider } from "../config";
import { type Cip30Api, walletErrorMessage } from "../wallet/cip30";
import { formatAda } from "./amounts";
import { PoolBusyError, PoolRuleError, WalletError } from "./errors";
import { payableLovelace, payoutForRedeem, poolValue, sharesForDeposit } from "./math";
import type { PoolAdapter, PoolState, Submitted } from "./types";

export type ChainProvider = BlockfrostProvider | KoiosProvider | YaciProvider;

// Where the dev and preview servers relay Koios (vite.config.ts): Koios
// sends no CORS headers, so a browser can only reach it through them.
export const KOIOS_PROXY = (origin: string, network: Network) => `${origin}/koios/${network}/api/v1`;

// The Mesh provider for the dashboard's provider choice (config.ts):
// devnet → Yaci's Blockfrost-compatible API, then Blockfrost, then Koios.
// `koiosUrl` replaces Koios's own address (the relay, in a browser).
export function createMeshProvider(provider: Provider, network: Network, koiosUrl?: string): ChainProvider {
  switch (provider.kind) {
    case "devnet":
      return new YaciProvider(provider.url);
    case "blockfrost":
      return new BlockfrostProvider(provider.projectId);
    case "koios":
      return koiosUrl ? new KoiosProvider(koiosUrl) : new KoiosProvider(network === "mainnet" ? "api" : network);
  }
}

const CARDANOSCAN: Record<Network, string> = {
  preprod: "https://preprod.cardanoscan.io",
  preview: "https://preview.cardanoscan.io",
  mainnet: "https://cardanoscan.io",
};

export function cardanoscanTx(network: Network, txHash: string): string {
  return `${CARDANOSCAN[network]}/transaction/${txHash}`;
}

export interface ChainPoolOptions {
  deployment: CauceDeployment;
  provider: ChainProvider;
  // What TxBuilder builds for: a network name, or a devnet's customNetwork.
  network: NetworkInput;
  // Where a transaction can be looked up; undefined on a devnet.
  explorerUrl?: (txHash: string) => string | undefined;
  // How often awaitConfirmation asks the provider, and when it gives up.
  pollMs?: number;
  confirmTimeoutMs?: number;
  // How long some of a transaction's inputs may be spent while others are
  // not before it counts as lost (someone else's transaction took one).
  // Default: a third of confirmTimeoutMs, at least 30 s, since an indexer can
  // show one address's spends well after another's.
  lostAfterMs?: number;
}

type InputRef = { txHash: string; outputIndex: number; address: string };

// Yaci Store reports a data hash for an inline datum that isn't the datum's
// hash, and Mesh refuses to spend such a UTxO. The inline datum is what the
// ledger and the scripts see. (off-chain/src/mandate-wallet-deploy.ts does the
// same for its Node transactions.)
function inlineOnly(utxo: UTxO): UTxO {
  if (!utxo.output.plutusData || !utxo.output.dataHash) return utxo;
  const { dataHash: _ignored, ...output } = utxo.output;
  return { ...utxo, output };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Every message in an error and its causes, to recognise ledger answers.
function errorText(e: unknown, depth = 0): string {
  if (e === null || e === undefined || depth > 5) return "";
  if (typeof e === "string") return e;
  if (typeof e !== "object") return String(e);
  const err = e as { message?: unknown; cause?: unknown; details?: unknown; info?: unknown };
  let details = "";
  try {
    details = JSON.stringify(err.details ?? err.info ?? "");
  } catch {
    // circular details: the message is enough
  }
  return [typeof err.message === "string" ? err.message : "", details, errorText(err.cause, depth + 1)].join(" ");
}

// The ledger, or an evaluator, says an input of ours is gone: someone else's
// transaction spent the pool UTxO between our read and our submit.
const CONTENTION =
  /BadInputsUTxO|unknown ?(transaction )?inputs?|UnknownOutputReference|already (been )?spent|missing from (the )?UTxO set/i;

function isCip30Decline(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === 2 || code === -3;
}

// Map a failure to build, sign or submit to the errors the screens know
// (types.ts). Anything else is rethrown as is: the screen shows a generic
// message and the console has the details.
export function classifyTxError(e: unknown): unknown {
  if (e instanceof PoolBusyError || e instanceof PoolRuleError || e instanceof WalletError) return e;
  if (e instanceof TxPlanError) {
    if (e.code === "SIGN_DECLINED") return new WalletError("You declined in the wallet.");
    if (e.code === "SIGNER_FAILED") {
      return new WalletError(walletErrorMessage(e.cause, "The wallet couldn't sign the transaction."));
    }
    if (e.code === "REJECTED" && CONTENTION.test(errorText(e))) return new PoolBusyError();
    return e;
  }
  if (e instanceof TxBuildError) {
    switch (e.code) {
      case "UTXO_NOT_FOUND":
        return new PoolBusyError();
      case "INSUFFICIENT_FUNDS":
        return new WalletError("Your wallet doesn't hold enough ADA for this and the network fee.");
      case "INSUFFICIENT_COLLATERAL":
        return new WalletError(
          "The pool contract needs collateral: keep a few ADA (5 is plenty) in your wallet beyond this amount.",
        );
      case "NETWORK_MISMATCH":
        return new WalletError("Your wallet is on another network than the pool.");
      case "EVALUATION_FAILED":
        if (CONTENTION.test(errorText(e))) return new PoolBusyError();
        return new PoolRuleError("The pool contract would reject this transaction. Refresh the page and try again.");
      default:
        return e;
    }
  }
  if (isCip30Decline(e)) return new WalletError("You declined in the wallet.");
  if (CONTENTION.test(errorText(e))) return new PoolBusyError();
  return e;
}

export function createChainPool(options: ChainPoolOptions): PoolAdapter {
  const { deployment, provider, network } = options;
  const pollMs = options.pollMs ?? 3_000;
  const confirmTimeoutMs = options.confirmTimeoutMs ?? 10 * 60_000;
  const lostAfterMs = options.lostAfterMs ?? Math.max(30_000, Math.floor(confirmTimeoutMs / 3));
  const shareUnit = deployment.sharePolicy + SHARE_TOKEN_NAME_HEX;
  const settingsAt = settingsAddress(deployment.settingsPolicy, deployment.networkId);
  // What each transaction this adapter submitted spends, to tell "landed"
  // from "lost the race" (see awaitConfirmation).
  const submitted = new Map<string, InputRef[]>();

  // The pool UTxO, checked by readPool before anything trusts it
  // (spec/pool.md › Trust assumptions: exactly one UTxO with the pool NFT, at
  // the pool script, only lovelace and the NFT, a datum that decodes), the
  // payouts beside it, and Settings for the outside cap.
  async function read(): Promise<{ chain: ChainPool; state: PoolState }> {
    const [poolUtxos, settingsUtxos] = await Promise.all([
      provider.fetchAddressUTxOs(deployment.poolAddress),
      provider.fetchAddressUTxOs(settingsAt),
    ]);
    let chain: ChainPool;
    let outsideCap: bigint;
    try {
      chain = readPool(poolUtxos.map(inlineOnly), deployment);
      outsideCap = readSettings(settingsUtxos.map(inlineOnly), deployment.settingsPolicy).settings.outsideCap;
    } catch (e) {
      throw new Error(`The pool on chain doesn't pass its checks: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      });
    }
    const state: PoolState = {
      source: "chain",
      cardanoLovelace: chain.lovelace,
      outsideLovelace: chain.datum.outside,
      outsideCapLovelace: outsideCap,
      shares: chain.datum.shares,
      cauceOwedLovelace: chain.datum.cauceOwed,
      payoutsLovelace: chain.payouts.reduce((sum, p) => sum + lovelaceOf(p.utxo), 0n),
    };
    return { chain, state };
  }

  async function sharesOf(wallet: Cip30Api): Promise<bigint> {
    const utxos = (await wallet.getUtxos()) ?? [];
    let total = 0n;
    for (const raw of utxos) {
      for (const a of toMeshUtxo(raw).output.amount) if (a.unit === shareUnit) total += BigInt(a.quantity);
    }
    return total;
  }

  // Build against the pool UTxO just read, have the wallet pay, sign and
  // submit through the provider. Resolves once submitted.
  async function send(parts: ReturnType<typeof depositParts>, wallet: Cip30Api): Promise<Submitted> {
    try {
      const builder = new TxBuilder({ network, provider });
      const built = await builder.build(parts, { payer: wallet });
      await built.sign();
      const inputs = built.inputs.map((i) => ({ txHash: i.txHash, outputIndex: i.outputIndex, address: i.address }));
      try {
        await built.submit();
      } catch (e) {
        // Outcome unknown: the bytes may be in the mempool. Retrying could
        // deposit twice, so hand back the hash and let awaitConfirmation say
        // whether it landed.
        if (!(e instanceof TxPlanError && e.code === "SUBMIT_FAILED")) throw e;
        console.warn("Pool transaction: submit outcome unknown, watching for it", e);
      }
      submitted.set(built.txHash, inputs);
      return { txHash: built.txHash };
    } catch (e) {
      const mapped = classifyTxError(e);
      if (mapped === e) console.error("Pool transaction failed", e);
      throw mapped;
    }
  }

  // "in": in a block and its scripts passed. "failed": in a block with
  // is_valid = false (a script failed; only the collateral was taken).
  async function found(txHash: string): Promise<"in" | "failed" | undefined> {
    let info: Awaited<ReturnType<ChainProvider["fetchTxInfo"]>> | undefined;
    try {
      info = await provider.fetchTxInfo(txHash);
    } catch {
      return undefined; // not indexed yet, or the provider doesn't know it
    }
    if (!info?.hash && !info?.block) return undefined;
    return info.validContract === false ? "failed" : "in";
  }

  // Which of `inputs` are still unspent, or undefined if the provider couldn't say.
  async function unspent(inputs: InputRef[]): Promise<InputRef[] | undefined> {
    const addresses = [...new Set(inputs.map((i) => i.address))];
    try {
      const live = (await Promise.all(addresses.map((a) => provider.fetchAddressUTxOs(a)))).flat();
      return inputs.filter((i) =>
        live.some((u) => u.input.txHash === i.txHash && u.input.outputIndex === i.outputIndex),
      );
    } catch {
      return undefined;
    }
  }

  return {
    async getPool() {
      return (await read()).state;
    },

    getShares: sharesOf,

    async deposit(lovelace, wallet) {
      if (lovelace <= 0n) throw new PoolRuleError("Enter more than 0 ADA.");
      const { chain, state } = await read();
      if (poolValue(state) <= 0n) throw new PoolRuleError("The pool has no value left, so it can't take deposits.");
      if (sharesForDeposit(state, lovelace) <= 0n) {
        throw new PoolRuleError("This deposit is too small to mint a share. Deposit more.");
      }
      return send(depositParts({ deployment, pool: chain, lovelace }), wallet);
    },

    async redeem(shares, wallet) {
      if (shares <= 0n) throw new PoolRuleError("Enter more than 0 shares.");
      const [{ chain, state }, held] = await Promise.all([read(), sharesOf(wallet)]);
      if (shares > held) throw new PoolRuleError("You don't hold that many shares.");
      if (shares >= state.shares) throw new PoolRuleError("The last share in the pool can't be redeemed.");
      const paid = payoutForRedeem(state, shares);
      if (paid > payableLovelace(state)) {
        throw new PoolRuleError(
          `Only ${formatAda(payableLovelace(state))} can be paid on Cardano right now. Redeem fewer shares, or wait for the relayer to bring money back.`,
        );
      }
      if (paid <= 0n) throw new PoolRuleError("Those shares are worth less than 1 lovelace. Redeem more.");
      return send(redeemParts({ deployment, pool: chain, shares }), wallet);
    },

    // In a block when the provider finds the hash. Otherwise, by what it
    // spent (as off-chain's submitAndWait does; a devnet can file a
    // transaction under another id): all its inputs gone means it landed, some
    // gone while others stay means another transaction took one and ours never
    // will.
    async awaitConfirmation(txHash) {
      const inputs = submitted.get(txHash);
      const deadline = Date.now() + confirmTimeoutMs;
      let partlySince: number | undefined;
      for (;;) {
        const seen = await found(txHash);
        if (seen === "failed") {
          submitted.delete(txHash);
          throw new Error(`${txHash} is on chain, but the pool contract refused it: only the collateral was taken.`);
        }
        if (seen === "in") break;
        if (inputs) {
          const left = await unspent(inputs);
          if (left && left.length === 0) break;
          if (left && left.length < inputs.length) {
            partlySince ??= Date.now();
            if (Date.now() - partlySince > lostAfterMs) {
              if ((await found(txHash)) === "in") break;
              submitted.delete(txHash);
              throw new Error(`Another transaction spent an input of ${txHash} first, so it never landed.`);
            }
          } else {
            partlySince = undefined;
          }
        }
        if (Date.now() > deadline) {
          throw new Error(`${txHash} isn't on chain after ${Math.round(confirmTimeoutMs / 60_000)} minutes.`);
        }
        await sleep(pollMs);
      }
      submitted.delete(txHash);
    },

    explorerUrl(txHash) {
      return options.explorerUrl?.(txHash);
    },
  };
}
