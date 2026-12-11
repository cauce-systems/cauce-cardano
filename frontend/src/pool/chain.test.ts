// The chain adapter against a fake provider and a fake transaction builder:
// what it reads, the rules it checks before the wallet is asked, and how it
// maps failures. The contract itself runs against a devnet in
// chain.devnet.test.ts.
import { TxBuildError, TxBuilder, TxPlanError, type UTxO } from "@meshsdk/core";
import { toTxUnspentOutput } from "@meshsdk/core-cst";
import { cauceDeployment, hasBundledBlueprint, settingsAddress } from "cauce-cardano-off-chain";
import preprodRecord from "cauce-cardano-off-chain/deployments/preprod.json";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cip30Api } from "../wallet/cip30";
import { type ChainProvider, cardanoscanTx, classifyTxError, createChainPool } from "./chain";
import type { DeploymentRecord } from "./deployment";
import { PoolBusyError, PoolRuleError, WalletError } from "./errors";

vi.mock("@meshsdk/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@meshsdk/core")>()),
  TxBuilder: vi.fn(),
}));

// The scripts of the recorded instance, from the bundled blueprint. Not checked
// against the record (deployment.test.ts does that): these tests only need a
// consistent deployment, and must not break when a validator changes before
// the next redeploy. Without a blueprint they skip (golden rule 2).
const record = preprodRecord as DeploymentRecord;
const built = cauceDeployment({ ...record, networkId: record.networkId as 0 | 1 });
const deployment = built ?? ({ sharePolicy: "", poolAddress: "", settingsPolicy: "", networkId: 0 } as never);

const ADA = 1_000_000n;
const POOL_NFT = deployment.sharePolicy + "706f6f6c";
const SHARE = deployment.sharePolicy + "7368617265";
const WALLET = "addr_test1qpemalsq5kju6np36lln4ssn7yq878z803mc5uq24dqqddq43ksvrdscvzhaka5gmy2thusadtsykgq82m5z23lcdctqxz6cte";

// PoolDatum { shares, outside, cauce_owed } as CBOR: Constr 0 [Int, Int, Int].
function cborInt(n: bigint): string {
  if (n < 24n) return n.toString(16).padStart(2, "0");
  if (n < 256n) return "18" + n.toString(16).padStart(2, "0");
  if (n < 65536n) return "19" + n.toString(16).padStart(4, "0");
  if (n < 4294967296n) return "1a" + n.toString(16).padStart(8, "0");
  return "1b" + n.toString(16).padStart(16, "0");
}
const poolDatum = (shares: bigint, outside: bigint, owed: bigint) =>
  `d8799f${cborInt(shares)}${cborInt(outside)}${cborInt(owed)}ff`;

function poolUtxo(lovelace: bigint, datum: string, extra: UTxO["output"]["amount"] = []): UTxO {
  return {
    input: { txHash: "02".repeat(32), outputIndex: 0 },
    output: {
      address: deployment.poolAddress,
      amount: [{ unit: "lovelace", quantity: String(lovelace) }, { unit: POOL_NFT, quantity: "1" }, ...extra],
      dataHash: "48".repeat(32), // what Yaci and Koios report beside an inline datum
      plutusData: datum,
    },
  };
}

// A Settings UTxO for the recorded instance, with the launch values
// (outside_cap 1,000 ADA).
const SETTINGS: UTxO = {
  input: { txHash: "0f".repeat(32), outputIndex: 0 },
  output: {
    address: built ? settingsAddress(deployment.settingsPolicy, deployment.networkId) : "",
    amount: [
      { unit: "lovelace", quantity: "1500000" },
      { unit: deployment.settingsPolicy + "73657474696e6773", quantity: "1" },
    ],
    plutusData: "d8799fd8799f186418641a02faf0801a3b9aca00ffd87a80d87a80ff",
  },
};

const payout = (lovelace: bigint): UTxO => ({
  input: { txHash: "0a".repeat(32), outputIndex: 1 },
  output: { address: deployment.poolAddress, amount: [{ unit: "lovelace", quantity: String(lovelace) }] },
});

function walletUtxo(shares: bigint, index = 0): UTxO {
  return {
    input: { txHash: "0b".repeat(32), outputIndex: index },
    output: {
      address: WALLET,
      amount: [{ unit: "lovelace", quantity: String(50n * ADA) }, ...(shares > 0n ? [{ unit: SHARE, quantity: String(shares) }] : [])],
    },
  };
}

function wallet(utxos: UTxO[]): Cip30Api {
  return {
    getNetworkId: async () => 0,
    getUsedAddresses: async () => [],
    getChangeAddress: async () => WALLET,
    getBalance: async () => "00",
    getUtxos: async () => utxos.map((u) => toTxUnspentOutput(u).toCbor()),
    signTx: async () => "a0",
    submitTx: async () => "00".repeat(32),
  };
}

function fakeProvider(byAddress: Record<string, UTxO[]>, txs: Record<string, unknown> = {}) {
  return {
    fetchAddressUTxOs: vi.fn(async (address: string) => byAddress[address] ?? []),
    fetchTxInfo: vi.fn(async (hash: string) => {
      if (txs[hash]) return txs[hash];
      throw new Error("not found");
    }),
  } as unknown as ChainProvider & { fetchAddressUTxOs: ReturnType<typeof vi.fn> };
}

const chainWith = (pool: UTxO[], txs: Record<string, unknown> = {}) => {
  const provider = fakeProvider({ [deployment.poolAddress]: pool, [SETTINGS.output.address]: [SETTINGS] }, txs);
  return { provider, adapter: createChainPool({ deployment, provider, network: "preprod", pollMs: 1, lostAfterMs: 5 }) };
};

// A builder whose build, sign and submit do what each test says.
function fakeBuild(steps: { build?: () => unknown; sign?: () => unknown; submit?: () => unknown }) {
  const built = {
    txHash: "ab".repeat(32),
    inputs: [{ txHash: "02".repeat(32), outputIndex: 0, address: deployment.poolAddress }],
    sign: vi.fn(async () => steps.sign?.()),
    submit: vi.fn(async () => steps.submit?.()),
  };
  const build = vi.fn(async () => {
    await steps.build?.();
    return built;
  });
  vi.mocked(TxBuilder).mockImplementation(function () {
    return { build } as unknown as TxBuilder;
  });
  return { build, built };
}

beforeEach(() => vi.mocked(TxBuilder).mockReset());

describe.skipIf(!hasBundledBlueprint())("chain pool: reading", () => {
  it("reads B, O, S and F from the pool UTxO, the cap from Settings, and the payouts beside it", async () => {
    const { adapter } = chainWith([poolUtxo(60n * ADA, poolDatum(50n * ADA, 5n * ADA, 3n * ADA)), payout(7n * ADA)]);
    expect(await adapter.getPool()).toEqual({
      source: "chain",
      cardanoLovelace: 60n * ADA,
      outsideLovelace: 5n * ADA,
      outsideCapLovelace: 1_000n * ADA,
      shares: 50n * ADA,
      cauceOwedLovelace: 3n * ADA,
      payoutsLovelace: 7n * ADA,
    });
  });

  it("refuses a pool UTxO that fails its checks (spec/pool.md › Trust assumptions)", async () => {
    // a second token in the pool UTxO
    const { adapter } = chainWith([poolUtxo(15n * ADA, poolDatum(15n * ADA, 0n, 0n), [{ unit: SHARE, quantity: "1" }])]);
    await expect(adapter.getPool()).rejects.toThrow(/doesn't pass its checks/);
  });

  it("refuses a datum that isn't a PoolDatum", async () => {
    const { adapter } = chainWith([poolUtxo(15n * ADA, "d8799f01ff")]);
    await expect(adapter.getPool()).rejects.toThrow(/doesn't pass its checks/);
  });

  it("refuses two UTxOs claiming to be the pool", async () => {
    const pool = poolUtxo(15n * ADA, poolDatum(15n * ADA, 0n, 0n));
    const { adapter } = chainWith([pool, { ...pool, input: { ...pool.input, outputIndex: 1 } }]);
    await expect(adapter.getPool()).rejects.toThrow(/doesn't pass its checks/);
  });

  it("counts the share tokens in the wallet's UTxOs", async () => {
    const { adapter } = chainWith([]);
    expect(await adapter.getShares(wallet([walletUtxo(3n * ADA), walletUtxo(2n, 1), walletUtxo(0n, 2)]))).toBe(3n * ADA + 2n);
    expect(await adapter.getShares(wallet([]))).toBe(0n);
  });

  it("links preprod transactions to Cardanoscan", () => {
    expect(cardanoscanTx("preprod", "ab")).toBe("https://preprod.cardanoscan.io/transaction/ab");
  });
});

describe.skipIf(!hasBundledBlueprint())("chain pool: rules checked before the wallet is asked", () => {
  const pool = () => chainWith([poolUtxo(60n * ADA, poolDatum(50n * ADA, 5n * ADA, 15n * ADA))]).adapter; // V = 50 ADA = S

  it("rejects a deposit of 0, or too small to mint a share", async () => {
    const { adapter } = chainWith([poolUtxo(60n * ADA, poolDatum(10n, 5n * ADA, 15n * ADA))]); // a share is worth 5 ADA
    await expect(adapter.deposit(0n, wallet([]))).rejects.toBeInstanceOf(PoolRuleError);
    await expect(adapter.deposit(1_000n, wallet([]))).rejects.toBeInstanceOf(PoolRuleError);
    expect(TxBuilder).not.toHaveBeenCalled();
  });

  it("rejects redeeming more than the wallet holds, or the last share", async () => {
    await expect(pool().redeem(ADA, wallet([walletUtxo(ADA - 1n)]))).rejects.toThrow("You don't hold that many shares.");
    await expect(pool().redeem(50n * ADA, wallet([walletUtxo(50n * ADA)]))).rejects.toThrow(/last share/);
    expect(TxBuilder).not.toHaveBeenCalled();
  });

  it("rejects a payout above what the pool can pay on Cardano: B less Cauce's fees and its minimum", async () => {
    // B = 60, F = 15, minimum 2: 43 ADA payable, though the shares are worth 45
    await expect(pool().redeem(45n * ADA, wallet([walletUtxo(45n * ADA)]))).rejects.toThrow(/Only 43 ADA can be paid/);
    expect(TxBuilder).not.toHaveBeenCalled();
  });

  it("builds a deposit with the off-chain parts against the pool just read, and returns once submitted", async () => {
    const { build, built } = fakeBuild({});
    const tx = await pool().deposit(10n * ADA, wallet([walletUtxo(0n)]));
    expect(tx).toEqual({ txHash: built.txHash });
    expect(built.sign).toHaveBeenCalled();
    expect(built.submit).toHaveBeenCalled();
    const [parts] = build.mock.calls[0] as unknown as [unknown[]];
    // spend the pool, mint the shares, the continuing pool output
    expect(parts).toHaveLength(3);
    expect(JSON.stringify(parts, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).toContain(`"${SHARE.slice(56)}":"${10n * ADA}"`);
  });
});

describe.skipIf(!hasBundledBlueprint())("chain pool: failures", () => {
  const pool = () => chainWith([poolUtxo(60n * ADA, poolDatum(50n * ADA, 0n, 0n))]).adapter;

  it("maps the person declining to WalletError", async () => {
    fakeBuild({ sign: () => Promise.reject(new TxPlanError("SIGN_DECLINED", "declined")) });
    await expect(pool().deposit(10n * ADA, wallet([]))).rejects.toThrow(new WalletError("You declined in the wallet."));
  });

  it("maps a wallet without enough ADA to WalletError", async () => {
    fakeBuild({ build: () => Promise.reject(new TxBuildError("INSUFFICIENT_FUNDS", "short", { details: {} } as never)) });
    await expect(pool().deposit(10n * ADA, wallet([]))).rejects.toBeInstanceOf(WalletError);
  });

  it("maps the ledger refusing a spent pool UTxO to PoolBusyError", async () => {
    const cause = new Error('{"BadInputsUTxO":[{"txId":"02..","index":0}]}');
    fakeBuild({ submit: () => Promise.reject(new TxPlanError("REJECTED", "rejected", { cause } as never)) });
    await expect(pool().deposit(10n * ADA, wallet([]))).rejects.toBeInstanceOf(PoolBusyError);
  });

  it("maps a pool UTxO gone at build time to PoolBusyError", async () => {
    fakeBuild({ build: () => Promise.reject(new TxBuildError("UTXO_NOT_FOUND", "gone", { details: {} } as never)) });
    await expect(pool().deposit(10n * ADA, wallet([]))).rejects.toBeInstanceOf(PoolBusyError);
  });

  it("maps a script failure at evaluation to PoolRuleError, unless an input was unknown", () => {
    const failed = new TxBuildError("EVALUATION_FAILED", "Script failed", { details: {} } as never);
    expect(classifyTxError(failed)).toBeInstanceOf(PoolRuleError);
    const unknown = new TxBuildError("EVALUATION_FAILED", "Unknown transaction input (missing from UTxO set)", {
      details: {},
    } as never);
    expect(classifyTxError(unknown)).toBeInstanceOf(PoolBusyError);
  });

  it("maps a raw CIP-30 decline (code 2) to WalletError", () => {
    expect(classifyTxError({ code: 2, info: "user declined" })).toBeInstanceOf(WalletError);
  });

  it("leaves anything else as it is, for the generic message", () => {
    const e = new Error("boom");
    expect(classifyTxError(e)).toBe(e);
  });
});

describe.skipIf(!hasBundledBlueprint())("chain pool: confirmation", () => {
  it("resolves when the provider finds the transaction", async () => {
    const { adapter } = chainWith([], { ["cd".repeat(32)]: { hash: "cd".repeat(32), block: "b" } });
    await expect(adapter.awaitConfirmation("cd".repeat(32))).resolves.toBeUndefined();
  });

  it("resolves when every input it spent is gone, though the hash isn't indexed", async () => {
    const pool = poolUtxo(60n * ADA, poolDatum(50n * ADA, 0n, 0n));
    const { adapter, provider } = chainWith([pool]);
    fakeBuild({});
    const { txHash } = await adapter.deposit(10n * ADA, wallet([]));
    provider.fetchAddressUTxOs.mockImplementation(async () => []);
    await expect(adapter.awaitConfirmation(txHash)).resolves.toBeUndefined();
  });

  it("rejects when another transaction spent one of its inputs and the rest stay", async () => {
    const pool = poolUtxo(60n * ADA, poolDatum(50n * ADA, 0n, 0n));
    const { adapter, provider } = chainWith([pool]);
    const { built } = fakeBuild({});
    built.inputs.push({ txHash: "0b".repeat(32), outputIndex: 0, address: WALLET });
    const { txHash } = await adapter.deposit(10n * ADA, wallet([]));
    // the pool UTxO is gone, the wallet's input is still there
    provider.fetchAddressUTxOs.mockImplementation(async (a: string) => (a === WALLET ? [walletUtxo(0n)] : []));
    await expect(adapter.awaitConfirmation(txHash)).rejects.toThrow(/never landed/);
  });

  it("rejects a transaction that landed with a failed script (only collateral taken)", async () => {
    const { adapter } = chainWith([], { ["cd".repeat(32)]: { hash: "cd".repeat(32), block: "b", validContract: false } });
    await expect(adapter.awaitConfirmation("cd".repeat(32))).rejects.toThrow(/refused it/);
  });

  it("hands back the hash when the submit outcome is unknown, so it isn't sent twice", async () => {
    const pool = poolUtxo(60n * ADA, poolDatum(50n * ADA, 0n, 0n));
    const { adapter } = chainWith([pool], { ["ab".repeat(32)]: { hash: "ab".repeat(32), block: "b" } });
    fakeBuild({ submit: () => Promise.reject(new TxPlanError("SUBMIT_FAILED", "timeout", { details: {} } as never)) });
    const { txHash } = await adapter.deposit(10n * ADA, wallet([]));
    await expect(adapter.awaitConfirmation(txHash)).resolves.toBeUndefined();
  });

  it("rejects when nothing happens before the timeout", async () => {
    const provider = fakeProvider({});
    const adapter = createChainPool({ deployment, provider, network: "preprod", pollMs: 1, confirmTimeoutMs: 10 });
    await expect(adapter.awaitConfirmation("ef".repeat(32))).rejects.toThrow(/isn't on chain/);
  });
});
