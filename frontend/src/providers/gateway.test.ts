import { describe, expect, it } from "vitest";
import { providersAdapterContract } from "./adapterContract";
import { bech32Encode } from "./chain/address";
import { FakeChain, FakeLedger, type FakeTab } from "./chain/fakeChain";
import { hexToBytes } from "./chain/plutusData";
import { createGatewayProviders, feeBpsOf } from "./gateway";
import { claimSplit } from "./math";
import { ProviderNotFoundError } from "./errors";

const NOW = Date.UTC(2026, 11, 10, 15, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const ADA = 1_000_000n;
const addr = (header: string, ...hashes: string[]) => bech32Encode("addr_test", hexToBytes(header + hashes.join("")));
const SETTLEMENT_HASH = "5e".repeat(28);
const SETTINGS_POLICY = "5f".repeat(28);
const settlementAddress = addr("70", SETTLEMENT_HASH);
const settingsAddress = addr("70", SETTINGS_POLICY);
const weatherPayee = addr("60", "11".repeat(28));
const llmPayee = addr("60", "22".repeat(28));
const owner = addr("00", "33".repeat(28), "44".repeat(28));

// A gateway and a chain that agree: weather has a tab claimed twice and still
// open, with calls since; llm has a tab that expired unclaimed (lapsed) and
// one that never claimed; search has no calls yet.
function world() {
  const chain = new FakeChain(settlementAddress, settingsAddress, SETTINGS_POLICY);
  const gw = new FakeLedger(chain, SETTLEMENT_HASH);
  gw.route("weather", weatherPayee, ADA);
  gw.route("llm", llmPayee, ADA / 2n);
  gw.route("search", addr("60", "55".repeat(28)), ADA / 4n);

  let w: FakeTab = chain.open({ owner, payee: weatherPayee, expiry: NOW + 20 * HOUR, lovelace: 3n * ADA + 40n * ADA }, NOW - 5 * HOUR);
  for (let i = 0; i < 6; i++) gw.call("weather", w, NOW - 4 * HOUR + i * MIN, `/forecast/${i}`);
  w = chain.claim(w, 6n * ADA, NOW - 3 * HOUR);
  for (let i = 0; i < 7; i++) gw.call("weather", w, NOW - 2 * HOUR + i * MIN);
  w = chain.claim(w, 13n * ADA, NOW - HOUR);
  for (let i = 0; i < 2; i++) gw.call("weather", w, NOW - 30 * MIN + i * MIN, "/alerts");

  const lapsed = chain.open({ owner, payee: llmPayee, expiry: NOW - HOUR, lovelace: 3n * ADA + 5n * ADA }, NOW - 26 * HOUR);
  for (let i = 0; i < 4; i++) gw.call("llm", lapsed, NOW - 25 * HOUR + i * MIN, "/complete");
  const fresh = chain.open({ owner, payee: llmPayee, expiry: NOW + 10 * HOUR, lovelace: 3n * ADA + 5n * ADA }, NOW - 2 * HOUR);
  for (let i = 0; i < 3; i++) gw.call("llm", fresh, NOW - HOUR + i * MIN, "/embed");
  return { chain, gw, tabs: { w, lapsed, fresh } };
}

const adapterFor = (gw: FakeLedger, chain: FakeChain, chainLabel: "preprod" | "devnet" = "preprod") =>
  createGatewayProviders({ gatewayUrl: "http://gw.test", reader: chain, chainLabel, fetch: gw.fetch as typeof fetch, now: () => NOW, cacheMs: 0 });

providersAdapterContract("gateway (in-memory gateway and chain)", async () => {
  const { chain, gw } = world();
  return adapterFor(gw, chain);
});

describe("gateway providers", () => {
  it("is real data: no Sample data label", async () => {
    const { chain, gw } = world();
    const r = await adapterFor(gw, chain).listProviders();
    expect(r.source).toBe("chain");
    expect(r.cauceFeeBps).toBe(100);
  });

  it("shows paid calls, earned, claimed and unclaimed from the gateway and the chain", async () => {
    const { chain, gw } = world();
    const a = adapterFor(gw, chain);
    const weather = await a.getProvider("weather");
    expect(weather).toMatchObject({ paidCalls: 15, earnedLovelace: 15n * ADA, claimedLovelace: 13n * ADA, unclaimedLovelace: 2n * ADA, lapsedLovelace: 0n, openTabs: 1 });
    expect(weather.receivedLovelace).toBe(13n * ADA - claimSplit(6n * ADA, 100).cauceFee - claimSplit(7n * ADA, 100).cauceFee);
    expect(weather.claims.map((c) => c.amountLovelace)).toEqual([7n * ADA, 6n * ADA]);
    expect(weather.recentCalls[0]).toMatchObject({ resource: "/alerts", voucherLovelace: 15n * ADA });
    const llm = await a.getProvider("llm");
    expect(llm).toMatchObject({ paidCalls: 7, earnedLovelace: 7n * ADA / 2n, unclaimedLovelace: 3n * ADA / 2n, lapsedLovelace: 2n * ADA, openTabs: 1 });
    expect(llm.recentCalls.every((c) => c.resource === "/embed" || c.at < NOW - HOUR)).toBe(true);
    expect((await a.getProvider("search")).paidCalls).toBe(0);
  });

  it("links claims to Cardanoscan on preprod, and nowhere on the devnet", () => {
    const { chain, gw } = world();
    const h = "ab".repeat(32);
    expect(adapterFor(gw, chain).explorerUrl(h)).toBe(`https://preprod.cardanoscan.io/transaction/${h}`);
    expect(adapterFor(gw, chain, "devnet").explorerUrl(h)).toBeUndefined();
  });

  it("shows the chain's numbers for a tab whose voucher is below what was claimed", async () => {
    const { chain, gw, tabs } = world();
    gw.ledger.tabs.find((t) => t.tabId.startsWith(tabs.w.tabId.txHash))!.voucherLovelace = (5n * ADA).toString();
    const weather = await adapterFor(gw, chain).getProvider("weather");
    expect(weather.earnedLovelace).toBe(13n * ADA);
    expect(weather.unclaimedLovelace).toBe(0n);
    expect(weather.recentCalls).toEqual([]);
    expect(weather.lastCallAt).toBeUndefined();
  });

  it("shows the chain's numbers for a tab whose voucher is more than the tab can pay", async () => {
    const { chain, gw, tabs } = world();
    gw.ledger.tabs.find((t) => t.tabId.startsWith(tabs.fresh.tabId.txHash))!.voucherLovelace = (6n * ADA).toString(); // holds 5 ADA
    const llm = await adapterFor(gw, chain).getProvider("llm");
    expect(llm.unclaimedLovelace).toBe(0n);
    expect(llm.recentCalls.some((c) => c.tab.txHash === tabs.fresh.tabId.txHash)).toBe(false);
  });

  it("refuses a gateway that claims on another network, or names an address that isn't its script", async () => {
    const { chain, gw } = world();
    await expect(createGatewayProviders({ gatewayUrl: "http://gw.test", reader: chain, chainLabel: "mainnet", fetch: gw.fetch as typeof fetch }).listProviders()).rejects.toThrow(/network/);
    gw.ledger.chain!.settlementHash = "00".repeat(28);
    await expect(adapterFor(gw, chain).listProviders()).rejects.toThrow(/isn't the script/);
  });

  it("refuses a gateway that doesn't say where it claims, and says when the gateway is down", async () => {
    const { chain } = world();
    const silent = new FakeLedger(null, SETTLEMENT_HASH);
    await expect(adapterFor(silent, chain).listProviders()).rejects.toThrow(/which settlement contract/);
    const down = createGatewayProviders({ gatewayUrl: "http://gw.test", reader: chain, chainLabel: "preprod", fetch: (async () => new Response("", { status: 502 })) as typeof fetch });
    await expect(down.listProviders()).rejects.toThrow(/502/);
  });

  it("throws ProviderNotFoundError for an unknown provider", async () => {
    const { chain, gw } = world();
    await expect(adapterFor(gw, chain).getProvider("nope")).rejects.toBeInstanceOf(ProviderNotFoundError);
  });

  it("finds the fee rate a claim paid, even after Settings changed", () => {
    expect(feeBpsOf(6n * ADA, 60_000n, 100)).toBe(100);
    expect(feeBpsOf(6n * ADA, 120_000n, 100)).toBe(200);
    expect(feeBpsOf(6n * ADA, 0n, 100)).toBe(0);
  });

  it("reads gateway and chain once for a list and the detail that follows", async () => {
    const { chain, gw } = world();
    let reads = 0;
    const counting = (async (u: string) => (reads++, gw.fetch(u))) as typeof fetch;
    const a = createGatewayProviders({ gatewayUrl: "http://gw.test", reader: chain, chainLabel: "preprod", fetch: counting, now: () => NOW });
    await a.listProviders();
    await a.getProvider("weather");
    expect(reads).toBe(1);
  });
});
