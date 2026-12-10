// A ProvidersAdapter with invented numbers, for building the screen before the
// API gateway (#21) and the settlement contract (#10) run on preprod. It plays
// the rules of spec/settlement.md forward: agents open prepaid tabs, every
// call raises the tab's cumulative voucher by its price, the gateway never
// serves past what the tab can pay, and it claims in batches of at least
// 100 ADA, split 99% / 1%. Seeded, so every load shows the same history.
import { ProviderNotFoundError } from "./errors";
import { claimSplit, tabKey } from "./math";
import {
  EXPIRING_SOON_MS,
  RECENT_LIMIT,
  type Claim,
  type PaidCall,
  type ProviderDetail,
  type ProvidersAdapter,
  type ProviderSummary,
  type Tab,
} from "./types";

const ADA = 1_000_000n;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// What a tab keeps for its owner when the pool asset is lovelace (spec › reserve).
const RESERVE = 2n * ADA;
// The gateway claims once a tab owes this much: below ~100 ADA, Cauce's 1%
// falls under the min-UTxO and the claim is rejected (#21).
const CLAIM_BATCH = 100n * ADA;
const CAUCE_FEE_BPS = 100;

// mulberry32: small, seeded, good enough for sample data.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

interface ProviderSpec {
  id: string;
  name: string;
  endpoint: string;
  resources: readonly string[];
  // lovelace per call, given a random number in [0, 1)
  price: (r: number) => bigint;
  // tabs agents opened with it: prepaid ADA, days ago, calls served, days to expiry from now
  tabs: readonly { agent: number; prepaidAda: number; openedDaysAgo: number; calls: number; expiresInHours?: number }[];
}

const PROVIDERS: readonly ProviderSpec[] = [
  {
    id: "llm",
    name: "LLM inference",
    endpoint: "api.inference.example/v1",
    resources: ["/chat/completions", "/embeddings"],
    price: (r) => 800_000n + BigInt(Math.floor(r * 16)) * 100_000n, // 0.8–2.3 ADA, by tokens
    tabs: [
      { agent: 0, prepaidAda: 1_500, openedDaysAgo: 12, calls: 640 },
      { agent: 1, prepaidAda: 600, openedDaysAgo: 6, calls: 210 },
    ],
  },
  {
    id: "weather",
    name: "Weather now",
    endpoint: "api.weather.example/v2",
    resources: ["/current", "/forecast", "/alerts"],
    price: () => 250_000n,
    tabs: [
      { agent: 0, prepaidAda: 400, openedDaysAgo: 9, calls: 1_180 },
      { agent: 2, prepaidAda: 120, openedDaysAgo: 3, calls: 312, expiresInHours: 10 },
    ],
  },
  {
    id: "market",
    name: "Market data",
    endpoint: "data.markets.example",
    resources: ["/quotes", "/candles", "/orderbook"],
    price: (r) => (r < 0.7 ? 500_000n : 1_000_000n),
    tabs: [
      { agent: 1, prepaidAda: 800, openedDaysAgo: 10, calls: 905 },
      { agent: 2, prepaidAda: 300, openedDaysAgo: 2, calls: 140 },
    ],
  },
  {
    id: "geocode",
    name: "Geocoding",
    endpoint: "geo.example/api",
    resources: ["/search", "/reverse"],
    price: () => 100_000n,
    tabs: [{ agent: 2, prepaidAda: 50, openedDaysAgo: 4, calls: 230 }],
  },
  {
    id: "translate",
    name: "Translation",
    endpoint: "translate.example/v1",
    resources: ["/translate"],
    price: () => 300_000n,
    tabs: [],
  },
];

function build(now: number, seed: number) {
  const rand = rng(seed);
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");
  const addr = () => "addr_test1q" + Array.from({ length: 52 }, () => BECH32[Math.floor(rand() * 32)]).join("");
  const agents = [addr(), addr(), addr()];

  const details = new Map<string, ProviderDetail>();
  for (const spec of PROVIDERS) {
    const payee = addr();
    const tabs: Tab[] = [];
    const calls: PaidCall[] = [];
    const claims: Claim[] = [];

    for (const t of spec.tabs) {
      const ref = { txHash: hex(64), index: Math.floor(rand() * 3) };
      const prepaid = BigInt(t.prepaidAda) * ADA;
      const opened = now - t.openedDaysAgo * DAY;
      const expiry = t.expiresInHours !== undefined ? now + t.expiresInHours * HOUR : opened + 30 * DAY;
      // Busier lately: times drawn towards now.
      const times = Array.from({ length: t.calls }, () => opened + Math.sqrt(rand()) * (now - opened - 60_000)).sort(
        (a, b) => a - b,
      );
      let voucher = 0n;
      let claimed = 0n;
      for (const at of times) {
        const price = spec.price(rand());
        // The gateway refuses a voucher the tab couldn't pay (Claim rule 4).
        if (voucher + price - claimed > prepaid - claimed - RESERVE) break;
        voucher += price;
        const resource = spec.resources[Math.floor(rand() * spec.resources.length)]!;
        calls.push({ id: `${tabKey(ref)}/${calls.length}`, at: Math.round(at), tab: ref, resource, priceLovelace: price, voucherLovelace: voucher });
        const claimAt = Math.round(at + 7 * 60_000);
        if (voucher - claimed >= CLAIM_BATCH && claimAt < now) {
          const delta = voucher - claimed;
          const { cauceFee, payee: toPayee } = claimSplit(delta, CAUCE_FEE_BPS);
          claims.push({
            txHash: hex(64),
            at: claimAt,
            tab: ref,
            voucherLovelace: voucher,
            amountLovelace: delta,
            cauceFeeLovelace: cauceFee,
            payeeLovelace: toPayee,
          });
          claimed = voucher;
        }
      }
      tabs.push({
        ref,
        owner: agents[t.agent]!,
        voucherLovelace: voucher,
        claimedLovelace: claimed,
        claimableLovelace: prepaid - claimed - RESERVE,
        expiry,
      });
    }

    calls.sort((a, b) => b.at - a.at);
    claims.sort((a, b) => b.at - a.at);
    const sum = (xs: readonly bigint[]) => xs.reduce((s, x) => s + x, 0n);
    const open = tabs.filter((t) => t.expiry > now);
    const earned = sum(tabs.map((t) => t.voucherLovelace));
    const claimedTotal = sum(tabs.map((t) => t.claimedLovelace));

    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const callsPerDay = Array.from({ length: 7 }, (_, i) => {
      const start = today.getTime() - (6 - i) * DAY;
      const end = start + DAY;
      return {
        day: i === 6 ? "Today" : new Date(start).toLocaleDateString("en-US", { weekday: "short" }),
        calls: calls.filter((c) => c.at >= start && c.at < end).length,
      };
    });

    details.set(spec.id, {
      id: spec.id,
      name: spec.name,
      endpoint: spec.endpoint,
      payee,
      paidCalls: calls.length,
      earnedLovelace: earned,
      claimedLovelace: claimedTotal,
      receivedLovelace: claimedTotal - sum(claims.map((c) => c.cauceFeeLovelace)),
      unclaimedLovelace: earned - claimedTotal,
      expiringLovelace: sum(
        open.filter((t) => t.expiry <= now + EXPIRING_SOON_MS).map((t) => t.voucherLovelace - t.claimedLovelace),
      ),
      openTabs: open.length,
      lastCallAt: calls[0]?.at,
      tabs,
      recentCalls: calls.slice(0, RECENT_LIMIT),
      claims,
      callsPerDay,
    });
  }
  return details;
}

function summary(d: ProviderDetail): ProviderSummary {
  const { tabs: _t, recentCalls: _r, claims: _c, callsPerDay: _d, ...rest } = d;
  return rest;
}

export function createMockProviders({
  now = Date.now(),
  seed = 24,
  // How long a read takes, so the skeletons show.
  delayMs = 0,
}: { now?: number; seed?: number; delayMs?: number } = {}): ProvidersAdapter {
  const details = build(now, seed);
  const wait = () => new Promise((resolve) => setTimeout(resolve, delayMs));
  return {
    async listProviders() {
      await wait();
      return { source: "sample", asOf: now, cauceFeeBps: CAUCE_FEE_BPS, providers: [...details.values()].map(summary) };
    },
    async getProvider(id) {
      await wait();
      const d = details.get(id);
      if (!d) throw new ProviderNotFoundError(id);
      return structuredClone(d);
    },
    explorerUrl() {
      return undefined;
    },
  };
}
