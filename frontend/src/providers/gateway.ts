// The real providers adapter (#46): the API gateway's records, checked against
// the settlement contract on the chain.
//
//   gateway (GET /ledger)  routes, paid calls, the newest voucher per tab
//   chain                  tab UTxOs (claimed, fees, expiry, balance), the
//                          claim history of each tab, Settings' cauce_fee_bps
//
// The gateway names where its tabs and Settings live; this adapter checks that
// the addresses are scripts with those hashes on the network the dashboard
// reads, then reads them itself. A tab whose voucher the chain contradicts
// (below `claimed`, or above what the tab can pay) is shown with the chain's
// numbers only: earned = claimed, and its calls are left out.
//
// Tabs that were closed are gone from the chain, so they drop out of the
// totals; paid calls still count every call the gateway served.
import type { ChainLabel } from "../config";
import { networkIdOf, scriptHashOf } from "./chain/address";
import { readCauceFeeBps, readTabDatum, SETTINGS_TOKEN_NAME_HEX, TAB_RESERVE, type TabDatum } from "./chain/datums";
import type { ChainReader, ChainTx, ChainUtxo } from "./chain/reader";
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

// GET /ledger (off-chain/src/gateway/gateway.ts). Amounts are decimal strings.
export interface GatewayLedger {
  asOf: number;
  chain: {
    networkId: 0 | 1;
    settlementAddress: string;
    settlementHash: string;
    settingsAddress: string;
    settingsPolicy: string;
  } | null;
  routes: {
    id: string;
    priceLovelace: string;
    payee: string;
    paidCalls: number;
    recentCalls: { id: number; tabId: string; resource: string; priceLovelace: string; voucherLovelace: string; at: number }[];
    callsPerHour: { hour: number; calls: number }[];
  }[];
  tabs: { tabId: string; route: string | null; voucherLovelace: string; servedLovelace: string; updatedAt: number }[];
}

export interface GatewayProvidersOptions {
  gatewayUrl: string;
  reader: ChainReader;
  // What the dashboard reads: the network for Cardanoscan links, "devnet" for none.
  chainLabel: ChainLabel;
  fetch?: typeof fetch;
  now?: () => number;
  // How long one read of gateway and chain is reused (list, then a detail).
  cacheMs?: number;
}

const EXPLORER: Record<Exclude<ChainLabel, "devnet">, string> = {
  preprod: "https://preprod.cardanoscan.io",
  preview: "https://preview.cardanoscan.io",
  mainnet: "https://cardanoscan.io",
};

const sum = (xs: readonly bigint[]) => xs.reduce((s, x) => s + x, 0n);
const max0 = (x: bigint) => (x > 0n ? x : 0n);

// The fee rate a claim paid: the one in force today if it explains the fee,
// otherwise the lowest that does (Settings may have changed since).
export function feeBpsOf(delta: bigint, fee: bigint, today: number): number {
  if (claimSplit(delta, today).cauceFee === fee) return today;
  for (let bps = 0; bps <= 10_000; bps++) if (claimSplit(delta, bps).cauceFee === fee) return bps;
  return today;
}

// Seven local calendar days ending today, from the gateway's hourly counts.
function perDay(hours: readonly { hour: number; calls: number }[], now: number) {
  return Array.from({ length: 7 }, (_, i) => {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (6 - i));
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return {
      day: i === 6 ? "Today" : start.toLocaleDateString("en-US", { weekday: "short" }),
      calls: hours.filter((h) => h.hour >= start.getTime() && h.hour < end.getTime()).reduce((s, h) => s + h.calls, 0),
    };
  });
}

function parseTabId(id: string): { txHash: string; index: number } | undefined {
  const m = /^([0-9a-f]{64})#(\d+)$/.exec(id);
  return m ? { txHash: m[1]!, index: Number(m[2]) } : undefined;
}

export function createGatewayProviders(o: GatewayProvidersOptions): ProvidersAdapter {
  const f = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = o.now ?? Date.now;
  const base = o.gatewayUrl.replace(/\/+$/, "");
  const expectedNetwork = o.chainLabel === "mainnet" ? 1 : 0;
  // Transactions never change: keep them across reads.
  const txs = new Map<string, Promise<ChainTx>>();
  const tx = (hash: string) => {
    let p = txs.get(hash);
    if (!p) {
      p = o.reader.tx(hash);
      p.catch(() => txs.delete(hash));
      txs.set(hash, p);
    }
    return p;
  };

  async function ledger(): Promise<GatewayLedger> {
    const res = await f(`${base}/ledger?recent=${RECENT_LIMIT}`);
    if (!res.ok) throw new Error(`The gateway answered ${res.status} to /ledger`);
    return (await res.json()) as GatewayLedger;
  }

  // Each claim on a tab, newest first: walk back from the tab's UTxO through
  // the transactions that spent an earlier UTxO of the same tab.
  async function claimsOf(utxo: ChainUtxo, datum: TabDatum, settlementAddress: string, networkId: 0 | 1, feeBps: number): Promise<Claim[]> {
    const out: Claim[] = [];
    let cur = { utxo, datum };
    while (cur.datum.claimed > 0n) {
      const t = await tx(cur.utxo.txHash);
      const prev = t.inputs
        .filter((i) => i.address === settlementAddress && i.datum)
        .map((i) => ({ utxo: i, datum: readTabDatum(i.datum!, networkId) }))
        .find((p) => p.datum && tabKey(p.datum.tabId) === tabKey(cur.datum.tabId)) as { utxo: ChainUtxo; datum: TabDatum } | undefined;
      if (!prev || prev.datum.claimed >= cur.datum.claimed) break;
      const amount = cur.datum.claimed - prev.datum.claimed;
      const fee = max0(cur.datum.fees - prev.datum.fees);
      const bps = feeBpsOf(amount, fee, feeBps);
      out.push({
        txHash: t.hash,
        at: t.time,
        tab: cur.datum.tabId,
        voucherLovelace: cur.datum.claimed,
        amountLovelace: amount,
        cauceFeeBps: bps,
        cauceFeeLovelace: fee,
        payeeLovelace: amount - fee,
      });
      cur = prev;
    }
    return out;
  }

  async function read(): Promise<{ asOf: number; cauceFeeBps: number; details: Map<string, ProviderDetail> }> {
    const l = await ledger();
    const c = l.chain;
    if (!c) throw new Error("The gateway doesn't say which settlement contract it claims on");
    if (networkIdOf(c.settlementAddress) !== expectedNetwork || c.networkId !== expectedNetwork) {
      throw new Error(`The gateway claims on another network than the dashboard reads (${o.chainLabel})`);
    }
    if (scriptHashOf(c.settlementAddress) !== c.settlementHash || scriptHashOf(c.settingsAddress) !== c.settingsPolicy) {
      throw new Error("The gateway's settlement or Settings address isn't the script it names");
    }

    const [settlementUtxos, settingsUtxos] = await Promise.all([o.reader.utxosAt(c.settlementAddress), o.reader.utxosAt(c.settingsAddress)]);
    const settings = settingsUtxos.filter((u) => (u.assets[c.settingsPolicy + SETTINGS_TOKEN_NAME_HEX] ?? 0n) === 1n);
    if (settings.length !== 1 || !settings[0]!.datum) throw new Error(`Expected one Settings UTxO, found ${settings.length}`);
    const cauceFeeBps = readCauceFeeBps(settings[0]!.datum);

    const chainTabs = settlementUtxos
      .filter((u) => u.address === c.settlementAddress && u.datum)
      .map((utxo) => ({ utxo, datum: readTabDatum(utxo.datum!, c.networkId) }))
      .filter((t): t is { utxo: ChainUtxo; datum: TabDatum } => t.datum !== undefined);

    const gatewayTabs = new Map(l.tabs.map((t) => [t.tabId, t]));
    const routeIds = new Set(l.routes.map((r) => r.id));
    const withClaims = await Promise.all(
      chainTabs.map(async (t) => ({ ...t, claims: await claimsOf(t.utxo, t.datum, c.settlementAddress, c.networkId, cauceFeeBps) })),
    );
    const asOf = Math.max(now(), l.asOf);

    const details = new Map<string, ProviderDetail>();
    for (const route of l.routes) {
      // A tab is this route's when it pays the route's payee; if several
      // routes share a payee, the route the gateway last served it through.
      const mine = withClaims.filter((t) => {
        if (t.datum.payee !== route.payee) return false;
        const seen = gatewayTabs.get(tabKey(t.datum.tabId))?.route;
        if (seen && routeIds.has(seen)) return seen === route.id;
        return l.routes.find((r) => r.payee === t.datum.payee)?.id === route.id;
      });

      const checked = new Set<string>();
      const tabs: Tab[] = mine.map(({ utxo, datum }) => {
        const key = tabKey(datum.tabId);
        const claimable = max0(utxo.lovelace - TAB_RESERVE - datum.fees);
        const raw = gatewayTabs.get(key)?.voucherLovelace;
        const voucher = raw === undefined ? undefined : BigInt(raw);
        const ok = voucher !== undefined && voucher >= datum.claimed && voucher - datum.claimed <= claimable;
        if (ok) checked.add(key);
        return {
          ref: datum.tabId,
          owner: datum.owner,
          voucherLovelace: ok ? voucher : datum.claimed,
          claimedLovelace: datum.claimed,
          claimableLovelace: claimable,
          expiry: Number(datum.expiry),
        };
      });
      const byKey = new Map(tabs.map((t) => [tabKey(t.ref), t]));

      const recentCalls: PaidCall[] = route.recentCalls
        .map((call) => ({ call, ref: parseTabId(call.tabId) }))
        .filter(({ call, ref }) => {
          const tab = ref && byKey.get(tabKey(ref));
          return tab && checked.has(tabKey(ref)) && call.at < tab.expiry && call.at <= asOf;
        })
        .map(({ call, ref }) => ({
          id: String(call.id),
          at: call.at,
          tab: ref!,
          resource: call.resource,
          priceLovelace: BigInt(call.priceLovelace),
          voucherLovelace: BigInt(call.voucherLovelace),
        }))
        .sort((a, b) => b.at - a.at)
        .slice(0, RECENT_LIMIT);

      const claims = mine.flatMap((t) => t.claims).sort((a, b) => b.at - a.at);
      const open = tabs.filter((t) => t.expiry > asOf);
      const expired = tabs.filter((t) => t.expiry <= asOf);
      const owed = (ts: readonly Tab[]) => sum(ts.map((t) => t.voucherLovelace - t.claimedLovelace));
      const claimed = sum(tabs.map((t) => t.claimedLovelace));
      const summary: ProviderSummary = {
        id: route.id,
        name: route.id,
        endpoint: `${base.replace(/^https?:\/\//, "")}/g/${route.id}`,
        payee: route.payee,
        paidCalls: route.paidCalls,
        earnedLovelace: sum(tabs.map((t) => t.voucherLovelace)),
        claimedLovelace: claimed,
        // From the datums, not the claim history: `fees` is every fee the tab's
        // claims accrued (spec › Claim rule 8), even if a walk back stopped short.
        receivedLovelace: claimed - sum(mine.map((t) => t.datum.fees)),
        unclaimedLovelace: owed(open),
        lapsedLovelace: owed(expired),
        expiringLovelace: owed(open.filter((t) => t.expiry <= asOf + EXPIRING_SOON_MS)),
        openTabs: open.length,
        ...(recentCalls[0] ? { lastCallAt: recentCalls[0].at } : {}),
      };
      details.set(route.id, {
        ...summary,
        asOf,
        tabs,
        recentCalls,
        claims,
        callsPerDay: perDay(route.callsPerHour.filter((h) => h.hour <= asOf), asOf),
      });
    }
    return { asOf, cauceFeeBps, details };
  }

  let cached: { at: number; value: ReturnType<typeof read> } | undefined;
  function snapshot() {
    const t = now();
    if (!cached || t - cached.at > (o.cacheMs ?? 5_000)) {
      const value = read();
      value.catch(() => (cached = undefined));
      cached = { at: t, value };
    }
    return cached.value;
  }

  return {
    async listProviders() {
      const { asOf, cauceFeeBps, details } = await snapshot();
      const providers = [...details.values()].map(({ asOf: _a, tabs: _t, recentCalls: _r, claims: _c, callsPerDay: _d, ...rest }) => rest);
      return { source: "chain", asOf, cauceFeeBps, providers };
    },
    async getProvider(id) {
      const detail = (await snapshot()).details.get(id);
      if (!detail) throw new ProviderNotFoundError(id);
      return detail;
    },
    explorerUrl(txHash) {
      return o.chainLabel === "devnet" ? undefined : `${EXPLORER[o.chainLabel]}/transaction/${txHash}`;
    },
  };
}

