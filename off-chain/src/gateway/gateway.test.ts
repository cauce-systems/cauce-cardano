import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { beforeEach, describe, expect, it } from "vitest";

import { TAB_RESERVE, type TabDatum } from "../settlement.js";
import { agentVkeyOf, signVoucher } from "../voucher-sign.js";
import { Gateway, type GatewayDeps, type TabView } from "./gateway.js";
import { SqliteTabStore } from "./store.js";

const ADA = 1_000_000n;
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const SETTLEMENT = "aa".repeat(28);
const SEED = "01".repeat(32);
const OTHER_SEED = "02".repeat(32);
const payee = serializeAddressObj(pubKeyAddress("11".repeat(28)), 0);
const stranger = serializeAddressObj(pubKeyAddress("22".repeat(28)), 0);
const owner = serializeAddressObj(pubKeyAddress("33".repeat(28)), 0);
const pool = serializeAddressObj(pubKeyAddress("44".repeat(28)), 0);
const TAB_ID = { txHash: "ab".repeat(32), outputIndex: 0 };
const TAB = `${TAB_ID.txHash}#0`;

const voucher = (amount: bigint, o: { seed?: string; payee?: string; tabId?: typeof TAB_ID } = {}) => {
  const v = { scriptHash: SETTLEMENT, payee: o.payee ?? payee, tabId: o.tabId ?? TAB_ID, amount };
  return signVoucher(v, o.seed ?? SEED);
};
const headers = (amount: bigint, sig = voucher(amount), tab = TAB) => ({ "x-cauce-tab": tab, "x-cauce-voucher": `${amount}:${sig}` });

type Chain = { tab: TabView | undefined };

function setup(over: Partial<GatewayDeps> = {}, cfg: Partial<ConstructorParameters<typeof Gateway>[1]> = {}) {
  const chain: Chain = {
    tab: {
      ref: { txHash: "cc".repeat(32), outputIndex: 0 },
      lovelace: 100n * ADA,
      tab: { owner, agentVkey: agentVkeyOf(SEED), payee, tabId: TAB_ID, claimed: 0n, fees: 0n, expiry: BigInt(NOW + 24 * HOUR) } satisfies TabDatum,
    },
  };
  const calls = { forwarded: [] as { url: string; headers: Headers }[], claimed: [] as { amount: bigint; signature: string }[] };
  let now = NOW;
  const deps: GatewayDeps = {
    now: () => now,
    settlementHash: SETTLEMENT,
    poolAddress: pool,
    cauceFeeBps: async () => 100n,
    lookupTab: async () => chain.tab,
    forward: async (req, target) => {
      calls.forwarded.push({ url: target.toString(), headers: req.headers });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    },
    claim: async (_view, amount, signature) => {
      calls.claimed.push({ amount, signature });
      chain.tab = { ...chain.tab!, tab: { ...chain.tab!.tab, claimed: amount } };
      return { txHash: "dd".repeat(32) };
    },
    store: new SqliteTabStore(":memory:"),
    ...over,
  };
  const gw = new Gateway(deps, {
    routes: [{ id: "weather", upstream: "http://api.test/v1", priceLovelace: ADA, payee }],
    minExpiryMs: 30 * 60_000,
    claimThreshold: 5n * ADA,
    claimEarlyMs: HOUR,
    feeEnvelope: 3n * ADA / 2n,
    ...cfg,
  });
  return { gw, chain, calls, deps, setNow: (t: number) => (now = t) };
}

const get = (gw: Gateway, path: string, h: Record<string, string> = {}) => gw.handle(new Request(`http://gw.test${path}`, { headers: h }));

describe("gateway: answering and serving", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it("answers 402 with the price and where to pay when there is no voucher", async () => {
    const r = await get(t.gw, "/g/weather/forecast?city=bue");
    expect(r.status).toBe(402);
    expect(r.headers.get("x-cauce-price")).toBe("1000000");
    const body = (await r.json()) as Record<string, any>;
    expect(body.price.lovelace).toBe("1000000");
    expect(body.payee).toBe(payee);
    expect(t.calls.forwarded).toHaveLength(0);
  });

  it("404s an unknown route and lists the routes without upstream URLs", async () => {
    expect((await get(t.gw, "/g/nope/x")).status).toBe(404);
    const list = (await (await get(t.gw, "/routes")).json()) as { routes: Record<string, unknown>[] };
    expect(list.routes).toEqual([{ id: "weather", priceLovelace: "1000000", payee }]);
  });

  it("serves a call against a valid voucher, forwards path and query, and strips our headers", async () => {
    const r = await get(t.gw, "/g/weather/forecast?city=bue", headers(2n * ADA));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(t.calls.forwarded[0]!.url).toBe("http://api.test/v1/forecast?city=bue");
    expect(t.calls.forwarded[0]!.headers.get("x-cauce-voucher")).toBeNull();
    expect(t.calls.forwarded[0]!.headers.get("x-cauce-tab")).toBeNull();
    expect(r.headers.get("x-cauce-served")).toBe("1000000");
  });

  it("never serves the same voucher beyond its amount: a replay is refused", async () => {
    const h = headers(2n * ADA);
    expect((await get(t.gw, "/g/weather/a", h)).status).toBe(200);
    expect((await get(t.gw, "/g/weather/a", h)).status).toBe(200); // 2 ADA covers two calls of 1 ADA
    const third = await get(t.gw, "/g/weather/a", h);
    expect(third.status).toBe(402);
    expect(((await third.json()) as any).minVoucher).toBe("3000000");
    expect(t.calls.forwarded).toHaveLength(2);
  });

  it("serves more when a higher cumulative voucher arrives, and an older one doesn't downgrade", async () => {
    await get(t.gw, "/g/weather/a", headers(1n * ADA));
    expect((await get(t.gw, "/g/weather/a", headers(1n * ADA))).status).toBe(402);
    expect((await get(t.gw, "/g/weather/a", headers(3n * ADA))).status).toBe(200);
    // an old voucher presented later is judged against the newest the gateway holds
    expect((await get(t.gw, "/g/weather/a", headers(1n * ADA))).status).toBe(200);
    expect(t.deps.store.get(TAB)?.voucherAmount).toBe(3n * ADA);
    expect(t.deps.store.get(TAB)?.served).toBe(3n * ADA);
  });

  it("refuses a voucher signed by another key, for another tab, or for another payee", async () => {
    const wrongKey = await get(t.gw, "/g/weather/a", headers(2n * ADA, voucher(2n * ADA, { seed: OTHER_SEED })));
    expect(wrongKey.status).toBe(403);
    const otherTab = await get(t.gw, "/g/weather/a", headers(2n * ADA, voucher(2n * ADA, { tabId: { txHash: "ee".repeat(32), outputIndex: 1 } })));
    expect(otherTab.status).toBe(403);
    const otherPayee = await get(t.gw, "/g/weather/a", headers(2n * ADA, voucher(2n * ADA, { payee: stranger })));
    expect(otherPayee.status).toBe(403);
    expect(t.calls.forwarded).toHaveLength(0);
    expect(t.deps.store.get(TAB)).toBeUndefined(); // nothing refused is remembered
  });

  it("refuses a tab that pays someone else", async () => {
    t.chain.tab!.tab.payee = stranger;
    const r = await get(t.gw, "/g/weather/a", headers(2n * ADA, voucher(2n * ADA, { payee: stranger })));
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).error).toMatch(/payee/);
  });

  it("refuses an unknown tab and a tab about to expire", async () => {
    t.chain.tab = undefined;
    expect((await get(t.gw, "/g/weather/a", headers(2n * ADA))).status).toBe(402);
    const soon = setup();
    soon.chain.tab!.tab.expiry = BigInt(NOW + 10 * 60_000);
    const r = await get(soon.gw, "/g/weather/a", headers(2n * ADA));
    expect(r.status).toBe(402);
    expect(((await r.json()) as any).error).toMatch(/expires/);
  });

  it("refuses a voucher the tab can't cover: the owner can sign for more than is locked", async () => {
    const t2 = setup();
    t2.chain.tab!.lovelace = TAB_RESERVE + 5n * ADA; // 5 ADA spendable
    expect((await get(t2.gw, "/g/weather/a", headers(5n * ADA))).status).toBe(200);
    const over = await get(t2.gw, "/g/weather/a", headers(6n * ADA));
    expect(over.status).toBe(402);
    expect(((await over.json()) as any).error).toMatch(/cover/);
    expect(t2.deps.store.get(TAB)?.voucherAmount).toBe(5n * ADA); // the bad voucher wasn't kept
  });

  it("counts what was already claimed and the fees owed against the balance", async () => {
    const t2 = setup();
    t2.chain.tab!.lovelace = TAB_RESERVE + 5n * ADA;
    t2.chain.tab!.tab.claimed = 3n * ADA;
    t2.chain.tab!.tab.fees = 30_000n;
    // spendable above the claim: 5 ADA - 30_000 fees = 4.97 ADA, so cumulative can reach 3 + 4.97
    expect((await get(t2.gw, "/g/weather/a", headers(7n * ADA))).status).toBe(200);
    expect((await get(t2.gw, "/g/weather/a", headers(8n * ADA))).status).toBe(402);
  });

  it("charges only for successful calls: an upstream error or timeout is given back", async () => {
    for (const how of ["500", "404", "throw"] as const) {
      const t2 = setup({
        forward: async () => {
          if (how === "throw") throw new Error("socket hang up");
          return new Response("nope", { status: Number(how) });
        },
      });
      const r = await get(t2.gw, "/g/weather/a", headers(2n * ADA));
      expect(r.status).toBe(how === "throw" ? 504 : Number(how) === 500 ? 502 : 404);
      expect(t2.deps.store.get(TAB)?.served).toBe(0n);
    }
  });

  it("two calls at once against a voucher that pays for one serve exactly one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t2 = setup({
      forward: async () => {
        await gate;
        return new Response("{}", { status: 200 });
      },
    });
    const h = headers(1n * ADA);
    const both = Promise.all([get(t2.gw, "/g/weather/a", h), get(t2.gw, "/g/weather/b", h)]);
    release();
    const statuses = (await both).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 402]);
  });

  it("refuses a path that tries to leave the registered upstream", async () => {
    for (const path of ["/g/weather/..%2f..%2fadmin", "/g/weather/%2e%2e/admin", "/g/weather//evil.test/x"]) {
      const r = await get(t.gw, path, headers(2n * ADA));
      expect([400, 404]).toContain(r.status);
    }
    expect(t.calls.forwarded.every((f) => f.url.startsWith("http://api.test/v1/"))).toBe(true);
  });

  it("refuses malformed voucher headers", async () => {
    for (const h of [{ "x-cauce-tab": "nope", "x-cauce-voucher": "1:abc" }, { "x-cauce-tab": TAB, "x-cauce-voucher": "abc" }, { "x-cauce-tab": TAB, "x-cauce-voucher": `-5:${"ab".repeat(64)}` }]) {
      expect((await get(t.gw, "/g/weather/a", h)).status).toBe(400);
    }
  });
});

describe("gateway: the ledger a dashboard reads (#46)", () => {
  const ledger = async (gw: Gateway, q = "") => {
    const r = await get(gw, `/ledger${q}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    return (await r.json()) as Record<string, any>;
  };

  it("lists each route's paid calls, newest first, with the voucher held at each call", async () => {
    const t = setup();
    await get(t.gw, "/g/weather/forecast?city=bue", headers(1n * ADA));
    t.setNow(NOW + 60_000);
    await get(t.gw, "/g/weather/alerts", headers(2n * ADA));
    const body = await ledger(t.gw);
    expect(body.asOf).toBe(NOW + 60_000);
    const [route] = body.routes;
    expect(route).toMatchObject({ id: "weather", priceLovelace: "1000000", payee, paidCalls: 2 });
    expect(route.recentCalls.map((c: any) => [c.resource, c.voucherLovelace, c.at, c.tabId])).toEqual([
      ["/alerts", "2000000", NOW + 60_000, TAB],
      ["/forecast", "1000000", NOW, TAB],
    ]);
    expect(route.callsPerHour).toEqual([{ hour: Math.floor(NOW / HOUR) * HOUR, calls: 2 }]);
    expect(body.tabs).toEqual([{ tabId: TAB, route: "weather", voucherLovelace: "2000000", servedLovelace: "2000000", updatedAt: NOW + 60_000 }]);
  });

  it("shows only the first segment of a path: the rest can carry the caller's data", async () => {
    const t = setup();
    await get(t.gw, "/g/weather/users/alice@example.com/forecast", headers(1n * ADA));
    await get(t.gw, "/g/weather", headers(2n * ADA));
    const text = JSON.stringify(await ledger(t.gw));
    expect(text).not.toContain("alice");
    expect(JSON.parse(text).routes[0].recentCalls.map((c: any) => c.resource)).toEqual(["/", "/users/…"]);
  });

  it("leaves out failed calls, signatures, query strings and upstream URLs", async () => {
    const t = setup({ forward: async () => new Response("nope", { status: 404 }) });
    await get(t.gw, "/g/weather/forecast?city=secret", headers(1n * ADA));
    const text = JSON.stringify(await ledger(t.gw));
    expect(text).not.toContain("secret");
    expect(text).not.toContain("api.test");
    expect(text).not.toContain(voucher(1n * ADA));
    expect(JSON.parse(text).routes[0].paidCalls).toBe(0);
  });

  it("caps the recent calls it returns", async () => {
    const t = setup();
    for (let i = 1; i <= 4; i++) await get(t.gw, "/g/weather/a", headers(BigInt(i) * ADA));
    expect((await ledger(t.gw, "?recent=3")).routes[0].recentCalls).toHaveLength(3);
    expect((await ledger(t.gw, "?recent=1000")).routes[0].recentCalls).toHaveLength(4);
    expect((await ledger(t.gw)).routes[0].paidCalls).toBe(4);
  });

  it("names the chain it claims on, so a reader can check it there", async () => {
    const chainInfo = { networkId: 0 as const, settlementAddress: "addr_test1x", settlementHash: SETTLEMENT, settingsAddress: "addr_test1y", settingsPolicy: "bb".repeat(28) };
    expect((await ledger(setup({ chainInfo }).gw)).chain).toEqual(chainInfo);
    expect((await ledger(setup().gw)).chain).toBeNull();
  });

  it("only reads", async () => {
    const t = setup();
    expect((await t.gw.handle(new Request("http://gw.test/ledger", { method: "POST" }))).status).toBe(405);
  });
});

describe("gateway: claiming in batches", () => {
  it("waits below the threshold and claims once the unclaimed amount reaches 5 ADA", async () => {
    const t = setup({}, { routes: [{ id: "weather", upstream: "http://api.test/v1", priceLovelace: ADA, payee }] });
    await get(t.gw, "/g/weather/a", headers(4n * ADA));
    expect(await t.gw.claimDue()).toEqual([]);
    await get(t.gw, "/g/weather/a", headers(5n * ADA));
    const out = await t.gw.claimDue();
    expect(out).toEqual([{ tabId: TAB, outcome: "claimed", amount: 5n * ADA }]);
    expect(t.calls.claimed).toEqual([{ amount: 5n * ADA, signature: voucher(5n * ADA) }]);
    expect(await t.gw.claimDue()).toEqual([]); // nothing new to claim
  });

  it("keeps serving while it waits, and claims the newest voucher in one claim", async () => {
    const t = setup();
    for (const n of [1n, 2n, 3n, 4n, 5n, 6n]) await get(t.gw, "/g/weather/a", headers(n * ADA));
    await t.gw.claimDue();
    expect(t.calls.claimed).toHaveLength(1);
    expect(t.calls.claimed[0]!.amount).toBe(6n * ADA);
  });

  it("claims early, an hour before expiry, if the payee gets at least the fee envelope", async () => {
    const t = setup();
    t.chain.tab!.tab.expiry = BigInt(NOW + 90 * 60_000);
    await get(t.gw, "/g/weather/a", headers(2n * ADA));
    expect(await t.gw.claimDue()).toEqual([]); // 90 min left: not yet
    t.setNow(NOW + 40 * 60_000); // 50 min left
    await get(t.gw, "/g/weather/a", headers(2n * ADA)); // (still serving: 2 ADA covers 2 calls, one used)
    const out = await t.gw.claimDue();
    expect(out[0]?.outcome).toBe("claimed");
    expect(t.calls.claimed[0]!.amount).toBe(2n * ADA);
  });

  it("does not claim early when the payout would fall below the fee envelope", async () => {
    const t = setup();
    t.chain.tab!.tab.expiry = BigInt(NOW + 31 * 60_000);
    t.setNow(NOW);
    await get(t.gw, "/g/weather/a", headers(1n * ADA)); // 1 ADA: the payee would get 0.99 < 1.5
    t.setNow(NOW + 5 * 60_000);
    expect(await t.gw.claimDue()).toEqual([]);
  });

  it("leaves a tab alone once it is closed, expired or gone from the chain", async () => {
    const t = setup();
    await get(t.gw, "/g/weather/a", headers(6n * ADA));
    t.chain.tab = undefined;
    expect((await t.gw.claimDue())[0]?.outcome).toBe("skipped:tab-not-on-chain");
    const t2 = setup();
    await get(t2.gw, "/g/weather/a", headers(6n * ADA));
    t2.setNow(NOW + 25 * HOUR);
    expect((await t2.gw.claimDue())[0]?.outcome).toBe("skipped:tab-expired");
    expect(t2.calls.claimed).toEqual([]);
  });

  it("a failed claim is reported, doesn't stop the others, and is retried next time", async () => {
    let fail = true;
    const t = setup({
      claim: async (_v, amount) => {
        if (fail) throw new Error("tx rejected");
        t.chain.tab = { ...t.chain.tab!, tab: { ...t.chain.tab!.tab, claimed: amount } };
        return { txHash: "dd".repeat(32) };
      },
    });
    await get(t.gw, "/g/weather/a", headers(6n * ADA));
    expect((await t.gw.claimDue())[0]?.outcome).toMatch(/^failed:tx rejected/);
    fail = false;
    expect((await t.gw.claimDue())[0]?.outcome).toBe("claimed");
  });

  it("two claim passes at once make one claim: the loop and a manual call must not race on the same tab", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t = setup({
      claim: async (_v, amount) => {
        await gate;
        t.chain.tab = { ...t.chain.tab!, tab: { ...t.chain.tab!.tab, claimed: amount } };
        return { txHash: "dd".repeat(32) };
      },
    });
    await get(t.gw, "/g/weather/a", headers(6n * ADA));
    const first = t.gw.claimDue();
    const second = t.gw.claimDue();
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b); // the second call gets the first pass's answer
    expect(a[0]?.outcome).toBe("claimed");
    expect(await t.gw.claimDue()).toEqual([]); // and a later pass finds nothing left
  });

  it("claims for a tab paying the pool without taking a fee out of the payout", async () => {
    const t = setup();
    t.chain.tab!.tab.payee = pool;
    const route = { id: "relay", upstream: "http://api.test/v1", priceLovelace: ADA, payee: pool };
    const t2 = setup({ lookupTab: async () => t.chain.tab }, { routes: [route] });
    await get(t2.gw, "/g/relay/a", headers(5n * ADA, voucher(5n * ADA, { payee: pool })));
    expect((await t2.gw.claimDue())[0]?.outcome).toBe("claimed");
  });
});
