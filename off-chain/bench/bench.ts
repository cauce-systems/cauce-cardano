import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";

import { walletDepositParts } from "@contracts-library/meshjs";
import { deserializeAddress, MeshWallet, type NetworkInput, output, type UTxO } from "@meshsdk/core";

import {
  type CauceDeployment,
  depositQuote,
  hasBundledBlueprint,
  LAUNCH_SETTINGS,
  lovelaceOf,
  MANDATE_TOKEN_NAME_HEX,
  mandateDatum,
  type MandateCaps,
  orderLockLovelace,
  periodBudget,
  periodEnd,
  readPeriodState,
  redeemQuote,
  scriptHashOf,
  SHARE_TOKEN_NAME_HEX,
  WALLET_MIN_LOVELACE,
} from "../src/index.js";
import {
  agentVkeyOf,
  cancelOrder,
  type Chain,
  type ChainEnv,
  type ChainProvider,
  claimTab,
  closeTab,
  createProvider,
  deploySettings,
  depositToPool,
  fetchMandate,
  fetchSettings,
  fetchPool,
  fetchSettlement,
  launchCauce,
  launchMandateWallet,
  lockOrderFromMandate,
  type MandateWallet,
  openTab,
  payTreasury,
  rebalancePool,
  redeemFromPool,
  refundOrder,
  releaseOrder,
  resolveNetwork,
  signVoucher,
  submitAndWait,
  waitForSettings,
} from "../src/node.js";
import type { BenchConfig } from "./config.js";
import { explainError } from "./errors.js";

// The test bench (#60): one local process that holds the test keys, runs one
// action at a time, and serves the page that drives it. The keys never leave
// this process: no response, log line or saved file carries the mnemonic or
// a private key.

const ADA = 1_000_000n;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The roles, each an account of the one test mnemonic. */
export const ROLES = ["owner", "agent", "relayer", "provider", "treasury"] as const;
export type Role = (typeof ROLES)[number];
const ROLE_NOTE: Record<Role, string> = {
  owner: "Funds the mandate wallet, buys (the orders' buyer), opens tabs, invests in the pool, launches Settings and the pool",
  agent: "Spends from the mandate wallet within its caps (pays the lock's fee) and signs vouchers",
  relayer: "Releases and cancels orders, rebalances the pool (pays Base in real life)",
  provider: "An API provider: the tab's payee, claims its vouchers",
  treasury: "Cauce's treasury: receives the accrued fees (never signs)",
};

export type LogEntry = {
  id: number;
  at: string;
  role: Role | "-";
  action: string;
  summary: string;
  status: "running" | "ok" | "failed";
  txHash?: string;
  explorer?: string;
  fee?: string;
  size?: number;
  note?: string;
  reason?: string;
  raw?: string;
};

/** What the bench deployed, saved between runs on a public network. */
type Saved = {
  /** The owner's key hash: the file belongs to this mnemonic's wallets only. */
  owner?: string;
  deployment?: CauceDeployment;
  mandate?: MandateWallet;
  /** Newest signed voucher per tab id (`txHash#index`). */
  vouchers: Record<string, { amount: bigint; signature: string }>;
};

// bigint-safe JSON, for the saved file and the API.
const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? { $bigint: v.toString() } : v);
const reviver = (_k: string, v: unknown) =>
  v && typeof v === "object" && "$bigint" in (v as object) ? BigInt((v as { $bigint: string }).$bigint) : v;
const plain = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/** "12.5" ADA → lovelace. Refuses anything but a non-negative decimal with at most 6 places. */
export function adaToLovelace(text: unknown, what = "amount"): bigint {
  const s = String(text ?? "").trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`The ${what} must be an ADA amount like 12.5`);
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * ADA + BigInt(frac.padEnd(6, "0"));
}

function wholeNumber(text: unknown, what: string): number {
  const n = Number(String(text ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) throw new Error(`The ${what} must be a positive number`);
  return n;
}

function refOf(text: unknown): { txHash: string; outputIndex: number } {
  const m = String(text ?? "").match(/^([0-9a-f]{64})#(\d+)$/);
  if (!m) throw new Error("Pick an item from the list (a txHash#index)");
  return { txHash: m[1], outputIndex: Number(m[2]) };
}

const refText = (r: { txHash: string; outputIndex: number | bigint }) => `${r.txHash}#${Number(r.outputIndex)}`;

export class Bench {
  readonly config: BenchConfig;
  private readonly stateFile: string | null;
  private provider: ChainProvider | null = null;
  private network: NetworkInput | null = null;
  private wallets = new Map<Role, MeshWallet>();
  private addresses = new Map<Role, string>();
  private agentSeed = "";
  private saved: Saved = { vouchers: {} };
  private log: LogEntry[] = [];
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();
  private generated = false;
  /** Why the bench couldn't start its wallets, in words; shown as a banner. */
  private initError: string | null = null;
  /** Set when an old saved file was moved aside, so the page can say where. */
  private archived: string | null = null;
  private ready: Promise<void>;

  constructor(config: BenchConfig, options: { stateDir?: string } = {}) {
    this.config = config;
    // Saved only on a public network with a mnemonic from the file: a devnet
    // starts over with every run.
    this.stateFile =
      config.label !== "devnet" && config.mnemonic && options.stateDir ? join(options.stateDir, `${config.label}.json`) : null;
    // Never let a bad MNEMONIC or a broken saved file kill the process: the
    // page shows the reason instead.
    this.ready = this.init().catch((error: unknown) => {
      this.wallets.clear();
      this.addresses.clear();
      this.initError = /mnemonic/i.test(String(error))
        ? "The MNEMONIC in off-chain/.env.local isn't a valid mnemonic: check the words (24, separated by spaces)"
        : `The test wallets couldn't start: ${explainError(error).reason}`;
    });
  }

  private async init(): Promise<void> {
    let words = this.config.mnemonic;
    if (!words) {
      if (this.config.label !== "devnet") return; // nothing to sign with; `missing` says so
      words = MeshWallet.brew() as string[];
      this.generated = true;
    }
    // The agent's voucher key: a 32-byte ed25519 seed derived from the
    // mnemonic, so it is stable across runs and never stored.
    this.agentSeed = createHmac("sha256", words.join(" ")).update("cauce-bench/agent-voucher-key").digest("hex");
    if (this.config.provider) this.provider = createProvider(this.config.provider);
    for (const [index, role] of ROLES.entries()) {
      const wallet = new MeshWallet({
        networkId: this.config.networkId,
        fetcher: this.provider ?? undefined,
        submitter: this.provider ?? undefined,
        key: { type: "mnemonic", words },
        accountIndex: index,
      });
      await wallet.init();
      this.wallets.set(role, wallet);
      this.addresses.set(role, await wallet.getChangeAddress());
    }
    words = null;
    if (this.stateFile && existsSync(this.stateFile)) {
      let saved: Saved | null = null;
      try {
        saved = JSON.parse(readFileSync(this.stateFile, "utf8"), reviver) as Saved;
      } catch {
        this.archive("it couldn't be read");
      }
      if (saved && saved.owner !== this.keyHash("owner")) this.archive("it belongs to another MNEMONIC");
      else if (saved) this.saved = saved;
    }
  }

  /**
   * Move the saved file aside (never delete it: it is the only record of how
   * to reach the money an old instance still holds).
   */
  private archive(why: string): void {
    if (!this.stateFile || !existsSync(this.stateFile)) return;
    const to = this.stateFile.replace(/\.json$/, `.${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    renameSync(this.stateFile, to);
    this.archived = `The previous instance was moved to ${to} (${why}). Its funds are still on chain.`;
    console.log(`[bench] ${this.archived}`);
  }

  private save(): void {
    if (!this.stateFile) return;
    mkdirSync(dirname(this.stateFile), { recursive: true });
    writeFileSync(this.stateFile, JSON.stringify(this.saved, replacer, 2));
  }

  private async chain(): Promise<Chain> {
    await this.ready;
    const missing = this.missing();
    if (missing.length > 0 || !this.provider) {
      throw new Error(`Not ready: ${missing.join("; ")}`);
    }
    if (!this.network) {
      const env: ChainEnv = {
        network: this.config.network,
        networkId: this.config.networkId,
        provider: this.config.provider!,
        mnemonic: [],
      };
      this.network = await resolveNetwork(env, this.provider);
    }
    return { provider: this.provider, network: this.network };
  }

  private wallet(role: Role): MeshWallet {
    const w = this.wallets.get(role);
    if (!w) throw new Error("No test wallet: see what's missing at the top of the page");
    return w;
  }

  private address(role: Role): string {
    const a = this.addresses.get(role);
    if (!a) throw new Error("No test wallet: see what's missing at the top of the page");
    return a;
  }

  private deployment(): CauceDeployment {
    if (!this.saved.deployment) throw new Error("Set up the bench's instance first (Set up)");
    return this.saved.deployment;
  }

  private mandate(): MandateWallet {
    if (!this.saved.mandate) throw new Error("Create the mandate wallet first");
    return this.saved.mandate;
  }

  // ---------------------------------------------------------- log

  /** Entries, newest first. */
  entries(): LogEntry[] {
    return [...this.log].reverse();
  }

  private start(role: Role | "-", action: string, summary: string): LogEntry {
    const entry: LogEntry = { id: this.nextId++, at: new Date().toISOString(), role, action, summary, status: "running" };
    this.log.push(entry);
    return entry;
  }

  private finish(entry: LogEntry, result: { txHash?: string; fee?: bigint; size?: number; note?: string } | undefined): void {
    entry.status = "ok";
    if (result?.txHash) {
      entry.txHash = result.txHash;
      entry.explorer = this.config.explorer(result.txHash);
    }
    if (result?.fee !== undefined) entry.fee = `${Number(result.fee) / 1e6} ADA`;
    if (result?.size !== undefined) entry.size = result.size;
    if (result?.note) entry.note = result.note;
    console.log(`[bench] #${entry.id} ${entry.action} ok${entry.txHash ? ` ${entry.txHash}` : ""}`);
  }

  private fail(entry: LogEntry, error: unknown): void {
    const { reason, raw } = explainError(error);
    entry.status = "failed";
    entry.reason = reason;
    entry.raw = raw;
    console.log(`[bench] #${entry.id} ${entry.action} failed: ${reason}`);
  }

  /**
   * Queue an action: runs after the ones before it (one at a time, so two
   * actions never race for the same UTxO). Returns its log entry at once.
   */
  run(action: string, params: Record<string, unknown>): LogEntry {
    const spec = Object.hasOwn(this.actions, action) ? this.actions[action] : undefined;
    if (!spec) {
      const entry = this.start("-", action, "unknown action");
      this.fail(entry, new Error(`Unknown action "${action}"`));
      return entry;
    }
    const entry = this.start(spec.role(params), action, spec.summary(params));
    const done = this.queue.then(async () => {
      try {
        this.finish(entry, await spec.run(params));
      } catch (error) {
        this.fail(entry, error);
      }
    });
    this.queue = done;
    return entry;
  }

  /** Resolves once every queued action has finished. */
  idle(): Promise<unknown> {
    return this.queue;
  }

  // ---------------------------------------------------------- actions

  private readonly actions: Record<
    string,
    {
      role: (p: Record<string, unknown>) => Role;
      summary: (p: Record<string, unknown>) => string;
      run: (p: Record<string, unknown>) => Promise<{ txHash?: string; fee?: bigint; size?: number; note?: string } | undefined>;
    }
  > = {
    fund: {
      role: (p) => this.roleOf(p.role),
      summary: (p) => `Fund ${String(p.role)} with ${String(p.ada)} ADA from the faucet`,
      run: async (p) => {
        const { provider } = await this.chain();
        const role = this.roleOf(p.role);
        const ada = adaToLovelace(p.ada, "faucet amount");
        if (this.config.provider?.kind !== "yaci" || !this.config.provider.adminUrl) {
          throw new Error(`There's no faucet on ${this.config.label}: send test ADA to ${this.address(role)} from the public faucet`);
        }
        const address = this.address(role);
        const before = (await provider.fetchAddressUTxOs(address)).length;
        await (provider as { addressTopup(a: string, ada: string): Promise<unknown> }).addressTopup(
          address,
          (Number(ada) / 1e6).toString(),
        );
        for (let i = 0; i < 30 && (await provider.fetchAddressUTxOs(address)).length === before; i++) await sleep(1_000);
        await sleep(11_000); // the wallets' UTxO cache (10 s)
        return { note: `${address} funded` };
      },
    },

    setup: {
      role: () => "owner",
      summary: (p) => `Launch Settings, the pool (${String(p.d0 ?? "10")} ADA of first shares) and settlement`,
      run: async (p) => {
        const chain = await this.chain();
        if (!hasBundledBlueprint()) throw new Error("No blueprint: run `just build` from the repo root");
        const owner = this.wallet("owner");
        const d0 = adaToLovelace(p.d0 ?? "10", "first deposit");
        await this.ensureAdaOnly(chain, "owner", 20n * ADA);
        const settings = await deploySettings({
          wallet: owner,
          provider: chain.provider,
          network: chain.network,
          networkId: this.config.networkId,
          settings: LAUNCH_SETTINGS,
          applyDelayMs: 60 * 60 * 1000,
        });
        await waitForSettings(chain.provider, settings.settingsPolicy, this.config.networkId);
        await sleep(11_000);
        await this.ensureAdaOnly(chain, "owner", d0 + 10n * ADA);
        const { deployment, tx } = await launchCauce({
          chain,
          launcher: owner,
          networkId: this.config.networkId,
          settingsPolicy: settings.settingsPolicy,
          relayer: this.keyHash("relayer"),
          treasury: this.address("treasury"),
          d0,
        });
        this.archive("Set up started a new instance");
        this.saved = { owner: this.keyHash("owner"), deployment, vouchers: {} };
        this.save();
        return { ...tx, note: `Settings ${settings.txHash}; pool launched. A new instance: older orders, tabs and the mandate wallet are forgotten.` };
      },
    },

    mandateCreate: {
      role: () => "owner",
      summary: (p) =>
        `Create the mandate wallet: ${String(p.perPurchase)} ADA per purchase, ${String(p.perPeriod)} ADA per ${String(p.periodMinutes)} min, funded with ${String(p.fund)} ADA`,
      run: async (p) => {
        const caps: MandateCaps = {
          perPurchaseMax: adaToLovelace(p.perPurchase, "per-purchase cap"),
          periodMax: adaToLovelace(p.perPeriod, "period cap"),
          periodMs: Math.round(wholeNumber(p.periodMinutes, "period length") * 60_000),
        };
        // A lock needs 10 s into the period and 30 s before its end: shorter
        // periods could never take one.
        if (caps.periodMs < 60_000) throw new Error("The period must be at least 1 minute");
        const chain = await this.chain();
        const deployment = this.deployment();
        const fund = adaToLovelace(p.fund, "fund");
        await this.ensureAdaOnly(chain, "owner", fund + 20n * ADA);
        const { wallet, txs } = await launchMandateWallet({
          owner: this.wallet("owner"),
          agentAddress: this.address("agent"),
          provider: chain.provider,
          network: chain.network,
          networkId: this.config.networkId,
          caps,
          settlementHash: deployment.settlementHash,
          fund,
        });
        this.saved.mandate = wallet;
        this.save();
        return { ...txs.mint, note: `Its own Settings: ${txs.settings.txHash}` };
      },
    },

    mandateDeposit: {
      role: () => "owner",
      summary: (p) => `Deposit ${String(p.ada)} ADA into the mandate wallet`,
      run: async (p) => {
        const chain = await this.chain();
        const mandate = this.mandate();
        const { walletUtxo } = await fetchMandate(chain.provider, mandate);
        const period = readPeriodState(walletUtxo, scriptHashOf(mandate.scripts.period));
        const parts = walletDepositParts({
          script: mandate.walletScript,
          walletUtxo,
          datum: mandateDatum(mandate.scripts, period),
          deposit: [{ unit: "lovelace", quantity: adaToLovelace(p.ada).toString() }],
        });
        return submitAndWait(chain, this.wallet("owner"), parts);
      },
    },

    lock: {
      role: () => "agent",
      summary: (p) => `Lock a ${String(p.price)} ADA order from the mandate wallet, deadline in ${String(p.deadlineMinutes)} min`,
      run: async (p) => {
        const chain = await this.chain();
        const deployment = this.deployment();
        const { settings } = await fetchSettings(chain.provider, deployment.settingsPolicy, this.config.networkId);
        const price = adaToLovelace(p.price, "price");
        const what = String(p.what ?? "").trim() || "a test purchase";
        const order = {
          buyer: this.address("owner"),
          // In the product this is the blake2b-256 of the quote; any 32 bytes do for a test.
          orderHash: createHmac("sha256", "cauce-bench/order").update(`${what}|${Date.now()}`).digest("hex"),
          price,
          deadline: BigInt(Date.now() + Math.round(wholeNumber(p.deadlineMinutes, "deadline") * 60_000)),
        };
        const lovelace = orderLockLovelace(price, settings.poolFeeBps, settings.cauceFeeBps);
        const stats = await lockOrderFromMandate({
          wallet: this.mandate(),
          agent: this.wallet("agent"),
          provider: chain.provider,
          network: chain.network,
          settlementAddress: deployment.settlementAddress,
          order,
          lovelace,
        });
        return {
          ...stats,
          txHash: stats.landedTxHash,
          note: `Locked ${Number(lovelace) / 1e6} ADA (price plus both fees)${stats.waitedMs ? `; waited ${Math.round(stats.waitedMs / 1000)} s for the next period` : ""}`,
        };
      },
    },

    release: {
      role: () => "relayer",
      summary: (p) => `Release order ${String(p.order).slice(0, 12)}…`,
      run: async (p) => {
        const chain = await this.chain();
        // In the product this is the Base payment's hash; any 32 bytes do for a test.
        const baseTxHash = randomBytes(32).toString("hex");
        const tx = await releaseOrder({ chain, deployment: this.deployment(), relayer: this.wallet("relayer"), order: refOf(p.order), baseTxHash });
        return { ...tx, note: "The whole order went to the pool, tagged with Cauce's fee. The relayer collects it with Rebalance in." };
      },
    },

    refund: {
      role: () => "owner",
      summary: (p) => `Refund order ${String(p.order).slice(0, 12)}…`,
      run: async (p) => {
        const chain = await this.chain();
        const tx = await refundOrder({ chain, deployment: this.deployment(), payer: this.wallet("owner"), order: refOf(p.order) });
        return { ...tx, note: "The whole order went back to the buyer (the owner)." };
      },
    },

    cancel: {
      role: () => "relayer",
      summary: (p) => `Cancel order ${String(p.order).slice(0, 12)}…`,
      run: async (p) => {
        const chain = await this.chain();
        const tx = await cancelOrder({ chain, deployment: this.deployment(), relayer: this.wallet("relayer"), order: refOf(p.order) });
        return { ...tx, note: "The whole order went back to the buyer (the owner)." };
      },
    },

    tabOpen: {
      role: () => "owner",
      summary: (p) => `Open a ${String(p.balance)} ADA tab paying the ${String(p.payee)}, expiring in ${String(p.expiryMinutes)} min`,
      run: async (p) => {
        const chain = await this.chain();
        const deployment = this.deployment();
        const payee = p.payee === "pool" ? deployment.poolAddress : this.address("provider");
        const tx = await openTab({
          chain,
          deployment,
          owner: this.wallet("owner"),
          agentVkey: agentVkeyOf(this.agentSeed),
          payee,
          balance: adaToLovelace(p.balance, "balance"),
          expiry: BigInt(Date.now() + Math.round(wholeNumber(p.expiryMinutes, "expiry") * 60_000)),
        });
        return { ...tx, note: `Tab id ${refText(tx.tabId)}; it holds 3 ADA of reserve on top of the balance` };
      },
    },

    voucher: {
      role: () => "agent",
      summary: (p) => `Sign a voucher for ${String(p.amount)} ADA (cumulative) on tab ${String(p.tabId).slice(0, 12)}…`,
      run: async (p) => {
        const chain = await this.chain();
        const tabId = String(p.tabId);
        const { tabs } = await fetchSettlement(chain.provider, this.deployment());
        const tab = tabs.find((t) => refText(t.tab.tabId) === tabId);
        if (!tab) throw new Error("That tab isn't open any more");
        const amount = adaToLovelace(p.amount, "voucher amount");
        if (amount <= tab.tab.claimed) {
          throw new Error(`Vouchers are cumulative: sign more than what was already claimed (${Number(tab.tab.claimed) / 1e6} ADA)`);
        }
        const signature = signVoucher(
          { scriptHash: this.deployment().settlementHash, payee: tab.tab.payee, tabId: tab.tab.tabId, amount },
          this.agentSeed,
        );
        this.saved.vouchers[tabId] = { amount, signature };
        this.save();
        return { note: `Signed off-chain (no transaction). The payee can claim up to ${Number(amount) / 1e6} ADA.` };
      },
    },

    claim: {
      role: () => "provider",
      summary: (p) => `Claim the newest voucher on tab ${String(p.tabId).slice(0, 12)}… (the payee: the provider, or the relayer for the pool)`,
      run: async (p) => {
        const chain = await this.chain();
        const deployment = this.deployment();
        const tabId = String(p.tabId);
        const voucher = this.saved.vouchers[tabId];
        if (!voucher) throw new Error("Sign a voucher for this tab first");
        const { tabs } = await fetchSettlement(chain.provider, deployment);
        const tab = tabs.find((t) => refText(t.tab.tabId) === tabId);
        if (!tab) throw new Error("That tab isn't open any more");
        const payer = tab.tab.payee === deployment.poolAddress ? this.wallet("relayer") : this.wallet("provider");
        const tx = await claimTab({ chain, deployment, payer, tab: tab.utxo.input, amount: voucher.amount, signature: voucher.signature });
        return { ...tx, note: "The payee was paid; the tab continues with the new claimed amount." };
      },
    },

    close: {
      role: () => "owner",
      summary: (p) => `Close tab ${String(p.tabId).slice(0, 12)}…`,
      run: async (p) => {
        const chain = await this.chain();
        const deployment = this.deployment();
        const { tabs } = await fetchSettlement(chain.provider, deployment);
        const tab = tabs.find((t) => refText(t.tab.tabId) === String(p.tabId));
        if (!tab) throw new Error("That tab isn't open any more");
        const tx = await closeTab({ chain, deployment, payer: this.wallet("owner"), tab: tab.utxo.input });
        delete this.saved.vouchers[String(p.tabId)];
        this.save();
        return { ...tx, note: "The rest went back to the owner; accrued fees went to the pool." };
      },
    },

    deposit: {
      role: () => "owner",
      summary: (p) => `Deposit ${String(p.ada)} ADA into the pool`,
      run: async (p) => {
        const chain = await this.chain();
        const deployment = this.deployment();
        const lovelace = adaToLovelace(p.ada);
        const { shares } = depositQuote(await fetchPool(chain.provider, deployment), lovelace);
        const tx = await depositToPool({ chain, deployment, investor: this.wallet("owner"), lovelace });
        return { ...tx, note: `Minted about ${Number(shares) / 1e6} shares` };
      },
    },

    redeem: {
      role: () => "owner",
      summary: (p) => `Redeem ${String(p.shares)} shares`,
      run: async (p) => {
        const chain = await this.chain();
        const deployment = this.deployment();
        const shares = adaToLovelace(p.shares, "number of shares");
        const { lovelace } = redeemQuote(await fetchPool(chain.provider, deployment), shares);
        const tx = await redeemFromPool({ chain, deployment, investor: this.wallet("owner"), shares });
        return { ...tx, note: `Paid out ${Number(lovelace) / 1e6} ADA` };
      },
    },

    rebalanceIn: {
      role: () => "relayer",
      summary: (p) => `Rebalance in: collect payouts, outside becomes ${String(p.outside)} ADA`,
      run: async (p) => {
        const chain = await this.chain();
        return rebalancePool({
          chain,
          deployment: this.deployment(),
          relayer: this.wallet("relayer"),
          collect: "all",
          newOutside: adaToLovelace(p.outside, "outside balance"),
        });
      },
    },

    rebalanceOut: {
      role: () => "relayer",
      summary: (p) => `Rebalance out: send ${String(p.ada)} ADA to the relayer to fund Base`,
      run: async (p) => {
        const chain = await this.chain();
        return rebalancePool({ chain, deployment: this.deployment(), relayer: this.wallet("relayer"), sendOut: adaToLovelace(p.ada) });
      },
    },

    payTreasury: {
      role: () => "relayer",
      summary: () => "Pay Cauce's accrued fees to the treasury",
      run: async () => {
        const chain = await this.chain();
        return payTreasury({ chain, deployment: this.deployment(), payer: this.wallet("relayer") });
      },
    },
  };

  private roleOf(value: unknown): Role {
    if (!ROLES.includes(value as Role)) throw new Error(`Unknown role "${String(value)}"`);
    return value as Role;
  }

  private keyHash(role: Role): string {
    const hash = deserializeAddress(this.address(role)).pubKeyHash;
    if (!hash) throw new Error(`The ${role} needs a key address`);
    return hash;
  }

  /**
   * Make sure `role` holds a UTxO of only ADA, at least `lovelace`: the seed
   * of a one-shot mint (Settings, the pool, the mandate wallet) must be one.
   * After the pool hands out shares, every UTxO of the owner may carry them,
   * so this pays `lovelace` from the role to itself as plain ADA.
   */
  private async ensureAdaOnly(chain: Chain, role: Role, lovelace: bigint): Promise<void> {
    const address = this.address(role);
    const utxos = await chain.provider.fetchAddressUTxOs(address);
    if (utxos.some((u) => u.output.amount.length === 1 && lovelaceOf(u) >= lovelace)) return;
    await submitAndWait(chain, this.wallet(role), [output({ address, value: [{ unit: "lovelace", quantity: lovelace.toString() }] })]);
    await sleep(11_000); // the wallets' UTxO cache (10 s)
  }

  // ---------------------------------------------------------- state

  private missing(): string[] {
    return this.initError ? [...this.config.missing, this.initError] : this.config.missing;
  }

  /** Everything the page shows. Each part degrades on its own. */
  async state(): Promise<Record<string, unknown>> {
    await this.ready;
    const status = {
      label: this.config.label,
      network: this.config.network,
      missing: this.missing(),
      archived: this.archived,
      blueprint: hasBundledBlueprint(),
      generatedWallet: this.generated,
      faucet: this.config.provider?.kind === "yaci" && Boolean(this.config.provider.adminUrl),
      chain: "unknown" as string,
    };
    const part = async <T>(f: () => Promise<T>): Promise<T | { error: string }> => {
      try {
        return await f();
      } catch (error) {
        return { error: explainError(error).reason };
      }
    };
    if (!this.provider || status.missing.length > 0) {
      return { status, roles: this.rolesWithoutChain(), log: this.entries() };
    }
    const provider = this.provider;
    const chainUp = await part(async () => {
      await provider.get("blocks/latest");
      return true;
    });
    status.chain = chainUp === true ? "up" : (chainUp as { error: string }).error;
    if (chainUp !== true) return { status, roles: this.rolesWithoutChain(), log: this.entries() };

    const roles = await part(() => this.rolesWithBalances());
    const deployment = this.saved.deployment;
    const instance = deployment
      ? {
          settingsPolicy: deployment.settingsPolicy,
          settlementAddress: deployment.settlementAddress,
          poolAddress: deployment.poolAddress,
          sharePolicy: deployment.sharePolicy,
        }
      : null;
    const settings = deployment ? await part(async () => (await fetchSettings(provider, deployment.settingsPolicy, this.config.networkId)).settings) : null;
    const mandate = this.saved.mandate ? await part(() => this.mandateView()) : null;
    const settlement = deployment ? await part(() => this.settlementView(deployment)) : null;
    const pool = deployment ? await part(() => this.poolView(deployment)) : null;
    return { status, roles, instance, settings, mandate, settlement, pool, log: this.entries() };
  }

  private rolesWithoutChain() {
    return ROLES.filter((r) => this.addresses.has(r)).map((role) => ({ role, note: ROLE_NOTE[role], address: this.address(role) }));
  }

  private async rolesWithBalances() {
    const share = this.saved.deployment ? this.saved.deployment.sharePolicy + SHARE_TOKEN_NAME_HEX : undefined;
    return Promise.all(
      ROLES.map(async (role) => {
        const utxos = await this.provider!.fetchAddressUTxOs(this.address(role));
        const sum = (unit: string) =>
          utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((s, a) => s + BigInt(a.quantity), 0n);
        return { role, note: ROLE_NOTE[role], address: this.address(role), lovelace: sum("lovelace"), shares: share ? sum(share) : 0n };
      }),
    );
  }

  private async mandateView() {
    const mandate = this.mandate();
    const { walletUtxo } = await fetchMandate(this.provider!, mandate);
    const now = Date.now();
    const state = readPeriodState(walletUtxo, scriptHashOf(mandate.scripts.period));
    const { spent, left } = periodBudget(state, now, mandate.caps);
    const balance = lovelaceOf(walletUtxo);
    return {
      address: mandate.walletAddress,
      nft: mandate.walletHash + MANDATE_TOKEN_NAME_HEX,
      caps: mandate.caps,
      balance,
      spendable: balance > WALLET_MIN_LOVELACE ? balance - WALLET_MIN_LOVELACE : 0n,
      spentThisPeriod: spent,
      leftThisPeriod: left,
      periodEnds: new Date(periodEnd(now, mandate.caps.periodMs)).toISOString(),
    };
  }

  private async settlementView(deployment: CauceDeployment) {
    const read = await fetchSettlement(this.provider!, deployment);
    const now = Date.now();
    return {
      orders: read.orders.map((o) => ({
        ref: refText(o.utxo.input),
        buyer: o.order.buyer,
        price: o.order.price,
        lovelace: o.lovelace,
        deadline: new Date(Number(o.order.deadline)).toISOString(),
        canRefund: Number(o.order.deadline) < now - 10_000,
      })),
      tabs: read.tabs.map((t) => {
        const id = refText(t.tab.tabId);
        return {
          ref: refText(t.utxo.input),
          tabId: id,
          payee: t.tab.payee === deployment.poolAddress ? "pool" : t.tab.payee,
          lovelace: t.lovelace,
          claimed: t.tab.claimed,
          fees: t.tab.fees,
          expiry: new Date(Number(t.tab.expiry)).toISOString(),
          expired: Number(t.tab.expiry) < now - 10_000,
          voucher: this.saved.vouchers[id]?.amount ?? null,
        };
      }),
      unreadable: read.unreadable.map((u) => ({ ref: refText(u.utxo.input), reason: u.reason })),
    };
  }

  private async poolView(deployment: CauceDeployment) {
    const pool = await fetchPool(this.provider!, deployment);
    const share = deployment.sharePolicy + SHARE_TOKEN_NAME_HEX;
    const owned = (await this.provider!.fetchAddressUTxOs(this.address("owner")))
      .flatMap((u: UTxO) => u.output.amount)
      .filter((a) => a.unit === share)
      .reduce((s, a) => s + BigInt(a.quantity), 0n);
    return {
      shares: pool.datum.shares,
      myShares: owned,
      lovelace: pool.lovelace,
      outside: pool.datum.outside,
      cauceOwed: pool.datum.cauceOwed,
      value: pool.value,
      // ADA per share, 6 decimals: V / S.
      valuePerShare: Number((pool.value * 1_000_000n) / pool.datum.shares) / 1e6,
      payouts: pool.payouts.map((p) => ({ ref: refText(p.utxo.input), lovelace: lovelaceOf(p.utxo), cauceFee: p.cauceFee })),
      refused: pool.refused.length,
    };
  }

  // ---------------------------------------------------------- http

  /**
   * The HTTP handler: the page, its script, `GET /api/state`,
   * `GET /api/log` and `POST /api/action`. A POST must be JSON from the
   * page's own origin (or no origin, as from curl or a test), so another
   * site open in the browser can't drive the bench.
   */
  async handle(req: IncomingMessage, res: ServerResponse, publicDir: string, origin: string): Promise<void> {
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
      res.end(type === "application/json" ? JSON.stringify(body, plain) : (body as string));
    };
    try {
      // Only this machine's own names: a page on another site that points its
      // name at 127.0.0.1 (DNS rebinding) sends its own Host and is refused.
      const port = new URL(origin).port;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(String(req.headers.host ?? ""))) return send(403, { error: "Open the bench at " + origin });
      const url = new URL(req.url ?? "/", origin);
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        return send(200, readFileSync(join(publicDir, "index.html"), "utf8"), "text/html; charset=utf-8");
      }
      if (req.method === "GET" && url.pathname === "/app.js") {
        return send(200, readFileSync(join(publicDir, "app.js"), "utf8"), "text/javascript; charset=utf-8");
      }
      if (req.method === "GET" && url.pathname === "/api/state") return send(200, await this.state());
      if (req.method === "GET" && url.pathname === "/api/log") return send(200, this.entries());
      if (req.method === "POST" && url.pathname === "/api/action") {
        const from = req.headers.origin;
        if (from !== undefined && !hosts.some((h) => from === `http://${h}`)) return send(403, { error: "Only the bench page can run actions" });
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
          return send(415, { error: "Send JSON" });
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { action?: string; params?: Record<string, unknown> };
        return send(202, this.run(String(body.action ?? ""), body.params ?? {}));
      }
      return send(404, { error: "Not found" });
    } catch (error) {
      return send(500, { error: explainError(error).reason });
    }
  }
}
