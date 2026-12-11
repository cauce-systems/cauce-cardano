import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { config as loadDotenv } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../src/index.js";
import { Bench, type LogEntry } from "./bench.js";
import { benchConfigFrom } from "./config.js";

// One full scenario through the bench's HTTP API (#60), the way the page
// drives it: fund, set up, a mandate wallet, an order released, the pool,
// a tab with a voucher. Runs when the .env seam names a devnet; skips
// otherwise. The bench never starts one.

if (existsSync("../.env")) loadDotenv({ path: "../.env", override: false });
const root = {
  CARDANO_NETWORK: process.env.CARDANO_NETWORK,
  INDEXER_URL: process.env.INDEXER_URL,
  YACI_ADMIN_URL: process.env.YACI_ADMIN_URL,
};
const onDevnet = Boolean(root.INDEXER_URL?.trim() && root.YACI_ADMIN_URL?.trim()) && hasBundledBlueprint();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type State = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.runIf(onDevnet).sequential("the bench on the devnet", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    // No MNEMONIC: a throwaway wallet for this run, as on the page.
    const bench = new Bench(benchConfigFrom({ ...root, CARDANO_NETWORK: root.CARDANO_NETWORK ?? "preprod" }, {}));
    server = createServer((req, res) => void bench.handle(req, res, `${import.meta.dirname}/public`, base));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server?.close());

  const state = async (): Promise<State> => (await (await fetch(`${base}/api/state`)).json()) as State;

  /** POST an action and wait until it's done; returns its log entry. */
  async function run(action: string, params: Record<string, unknown> = {}): Promise<LogEntry> {
    const res = await fetch(`${base}/api/action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, params }),
    });
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as LogEntry;
    for (;;) {
      const entry = ((await (await fetch(`${base}/api/log`)).json()) as LogEntry[]).find((e) => e.id === id)!;
      if (entry.status !== "running") {
        console.log(`[bench] ${action}: ${entry.status} ${entry.txHash ?? ""} ${entry.reason ?? entry.note ?? ""}`);
        return entry;
      }
      await sleep(1_000);
    }
  }

  async function ok(action: string, params: Record<string, unknown> = {}): Promise<LogEntry> {
    const entry = await run(action, params);
    expect(entry.reason ?? "", `${action}: ${entry.raw ?? ""}`).toBe("");
    expect(entry.status).toBe("ok");
    return entry;
  }

  it("shows the devnet and the roles", async () => {
    const s = await state();
    expect(s.status).toMatchObject({ label: "devnet", chain: "up", faucet: true, generatedWallet: true, missing: [] });
    expect(s.roles.map((r: State) => r.role)).toEqual(["owner", "agent", "relayer", "provider", "treasury"]);
  });

  it("funds the roles from the faucet", async () => {
    await ok("fund", { role: "owner", ada: "500" });
    await ok("fund", { role: "agent", ada: "20" });
    await ok("fund", { role: "relayer", ada: "50" });
    await ok("fund", { role: "provider", ada: "20" });
    const s = await state();
    expect(BigInt(s.roles[0].lovelace)).toBe(500_000_000n);
  }, 240_000);

  it("refuses an action before setup, with a readable reason", async () => {
    const entry = await run("deposit", { ada: "5" });
    expect(entry.status).toBe("failed");
    expect(entry.reason).toMatch(/Set up the bench's instance first/);
  });

  it("sets up its own instance", async () => {
    const entry = await ok("setup", { d0: "10" });
    expect(entry.explorer).toMatch(/\/txs\/[0-9a-f]{64}$/);
    const s = await state();
    expect(s.instance.poolAddress).toMatch(/^addr_test/);
    expect(s.pool).toMatchObject({ shares: "10000000", outside: "0", cauceOwed: "0", valuePerShare: 1 });
  }, 240_000);

  it("creates the mandate wallet and shows its budget", async () => {
    await ok("mandateCreate", { perPurchase: "51", perPeriod: "100", periodMinutes: "60", fund: "120" });
    const s = await state();
    expect(s.mandate).toMatchObject({ balance: "120000000", spentThisPeriod: "0", leftThisPeriod: "100000000" });
  }, 240_000);

  it("locks an order from the mandate wallet, and the relayer releases it", async () => {
    await ok("lock", { what: "bench test", price: "5", deadlineMinutes: "10" });
    let s = await state();
    expect(s.settlement.orders).toHaveLength(1);
    expect(s.settlement.orders[0].lovelace).toBe("5100000");
    expect(s.mandate.spentThisPeriod).toBe("5100000");
    await ok("release", { order: s.settlement.orders[0].ref });
    s = await state();
    expect(s.settlement.orders).toHaveLength(0);
    expect(s.pool.payouts).toHaveLength(1);
  }, 240_000);

  it("deposits, collects the payout and redeems at a higher value per share", async () => {
    await ok("deposit", { ada: "20" });
    await ok("rebalanceIn", { outside: "0" });
    let s = await state();
    expect(s.pool.payouts).toHaveLength(0);
    expect(BigInt(s.pool.cauceOwed)).toBe(50_000n);
    expect(s.pool.valuePerShare).toBeGreaterThan(1);
    await ok("redeem", { shares: "5" });
    s = await state();
    expect(BigInt(s.pool.myShares)).toBe(25_000_000n); // 10 at launch + 20 deposited − 5
  }, 240_000);

  it("opens a tab, signs a voucher, claims it and closes after expiry", async () => {
    await ok("tabOpen", { payee: "provider", balance: "20", expiryMinutes: "1.5" });
    let s = await state();
    const tabId = s.settlement.tabs[0].tabId;
    await ok("voucher", { tabId, amount: "6" });
    const refused = await run("voucher", { tabId, amount: "0" });
    expect(refused.reason).toMatch(/more than what was already claimed/);
    await ok("claim", { tabId });
    s = await state();
    expect(s.settlement.tabs[0]).toMatchObject({ claimed: "6000000", fees: "60000" });
    const wait = Date.parse(s.settlement.tabs[0].expiry) - Date.now() + 15_000;
    if (wait > 0) await sleep(wait);
    await ok("close", { tabId });
    s = await state();
    expect(s.settlement.tabs).toHaveLength(0);
  }, 300_000);

  it("logged every transaction with its hash", async () => {
    const log = (await (await fetch(`${base}/api/log`)).json()) as LogEntry[];
    const txs = log.filter((e) => e.status === "ok" && !["fund", "voucher"].includes(e.action));
    expect(txs.length).toBeGreaterThanOrEqual(10);
    for (const e of txs) expect(e.txHash, e.action).toMatch(/^[0-9a-f]{64}$/);
  });
});
