// Test helpers: Plutus data to CBOR, and an in-memory chain and gateway that
// follow the tab rules of spec/settlement.md. Used by the unit tests only.
import { bech32Decode } from "./address";
import { SETTINGS_TOKEN_NAME_HEX, TAB_RESERVE } from "./datums";
import { decodePlutusData, isConstr, type PlutusData } from "./plutusData";
import type { ChainReader, ChainTx, ChainUtxo } from "./reader";
import { claimSplit } from "../math";
import type { GatewayLedger } from "../gateway";

function head(major: number, n: bigint): string {
  const m = major << 5;
  const h = (x: number) => x.toString(16).padStart(2, "0");
  if (n < 24n) return h(m | Number(n));
  for (const [info, bytes] of [[24, 1], [25, 2], [26, 4], [27, 8]] as const)
    if (n < 1n << BigInt(8 * bytes)) return h(m | info) + n.toString(16).padStart(bytes * 2, "0");
  throw new Error("too big");
}

export function encodePlutusData(d: PlutusData): string {
  if ("int" in d) return d.int >= 0n ? head(0, d.int) : head(1, -1n - d.int);
  if ("bytes" in d) return head(2, BigInt(d.bytes.length / 2)) + d.bytes;
  if ("list" in d) return "9f" + d.list.map(encodePlutusData).join("") + "ff";
  if ("map" in d) return head(5, BigInt(d.map.length)) + d.map.map(([k, v]) => encodePlutusData(k) + encodePlutusData(v)).join("");
  if (!isConstr(d)) throw new Error("not Plutus data");
  const tag = d.constructor < 7 ? 121 + d.constructor : 1280 + d.constructor - 7;
  return head(6, BigInt(tag)) + encodePlutusData({ list: d.fields });
}

const C = (constructor: number, ...fields: PlutusData[]): PlutusData => ({ constructor, fields });
const I = (n: bigint | number): PlutusData => ({ int: BigInt(n) });
const B = (bytes: string): PlutusData => ({ bytes });

// A bech32 key or script address as Plutus data.
export function addressData(address: string): PlutusData {
  const { bytes } = bech32Decode(address);
  const hex = Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
  const type = bytes[0]! >> 4;
  const cred = (script: boolean, h: string) => C(script ? 1 : 0, B(h));
  const stake = type <= 3 ? C(0, C(0, cred(Boolean(type & 2), hex.slice(58, 114)))) : C(1);
  return C(0, cred(Boolean(type & 1), hex.slice(2, 58)), stake);
}

export interface FakeTab {
  owner: string;
  payee: string;
  tabId: { txHash: string; index: number };
  claimed: bigint;
  fees: bigint;
  expiry: number;
  lovelace: bigint;
}

export const tabDatumCbor = (t: FakeTab) =>
  encodePlutusData(
    C(1, addressData(t.owner), B("aa".repeat(32)), addressData(t.payee), C(0, B(t.tabId.txHash), I(t.tabId.index)), I(t.claimed), I(t.fees), I(t.expiry)),
  );

export const settingsDatumCbor = (cauceFeeBps: number) => encodePlutusData(C(0, C(0, I(100), I(cauceFeeBps), I(100_000_000), I(1_000_000_000)), C(1), C(1)));

let counter = 0;
export const hash = () => (++counter).toString(16).padStart(64, "0");

// A chain holding a settlement address with tabs, and Settings. `claim` moves
// a tab like a Claim transaction does (spec › Claim): claimed up, fee accrued,
// payout out.
export class FakeChain implements ChainReader {
  utxos: ChainUtxo[] = [];
  txs = new Map<string, ChainTx>();

  constructor(
    readonly settlementAddress: string,
    readonly settingsAddress: string,
    readonly settingsPolicy: string,
    public cauceFeeBps = 100,
  ) {
    this.utxos.push({
      txHash: hash(),
      index: 0,
      address: settingsAddress,
      lovelace: 2_000_000n,
      assets: { [settingsPolicy + SETTINGS_TOKEN_NAME_HEX]: 1n },
      datum: decodePlutusData(settingsDatumCbor(cauceFeeBps)),
    });
  }

  private utxoOf(t: FakeTab, txHash: string): ChainUtxo {
    return { txHash, index: 0, address: this.settlementAddress, lovelace: t.lovelace, assets: {}, datum: decodePlutusData(tabDatumCbor(t)) };
  }

  open(t: Omit<FakeTab, "claimed" | "fees" | "tabId">, at: number): FakeTab {
    const tab: FakeTab = { ...t, claimed: 0n, fees: 0n, tabId: { txHash: hash(), index: 0 } };
    const h = hash();
    const out = this.utxoOf(tab, h);
    this.utxos.push(out);
    this.txs.set(h, { hash: h, time: at, inputs: [], outputs: [out] });
    return tab;
  }

  claim(tab: FakeTab, voucher: bigint, at: number, bps = this.cauceFeeBps): FakeTab {
    const prevUtxo = this.utxos.find((u) => u.datum && encodePlutusData(u.datum) === tabDatumCbor(tab))!;
    const delta = voucher - tab.claimed;
    const { cauceFee, payee } = claimSplit(delta, bps);
    if (delta - (tab.lovelace - TAB_RESERVE - tab.fees) > 0n) throw new Error("tab can't cover it");
    const next: FakeTab = { ...tab, claimed: voucher, fees: tab.fees + cauceFee, lovelace: tab.lovelace - payee };
    const h = hash();
    const out = this.utxoOf(next, h);
    this.utxos = this.utxos.filter((u) => u !== prevUtxo).concat(out);
    this.txs.set(h, { hash: h, time: at, inputs: [prevUtxo], outputs: [out] });
    return next;
  }

  async utxosAt(address: string) {
    return this.utxos.filter((u) => u.address === address);
  }

  async tx(h: string) {
    const t = this.txs.get(h);
    if (!t) throw new Error(`no tx ${h}`);
    return t;
  }
}

// A gateway's /ledger, built call by call.
export class FakeLedger {
  ledger: GatewayLedger;
  private id = 0;

  constructor(chain: FakeChain | null, settlementHash: string, networkId: 0 | 1 = 0) {
    this.ledger = {
      asOf: 0,
      chain: chain && {
        networkId,
        settlementAddress: chain.settlementAddress,
        settlementHash,
        settingsAddress: chain.settingsAddress,
        settingsPolicy: chain.settingsPolicy,
      },
      routes: [],
      tabs: [],
    };
  }

  route(id: string, payee: string, price: bigint) {
    this.ledger.routes.push({ id, priceLovelace: price.toString(), payee, paidCalls: 0, recentCalls: [], callsPerHour: [] });
  }

  // A served call: the voucher rises by the price.
  call(routeId: string, tab: FakeTab, at: number, resource = "/x") {
    const route = this.ledger.routes.find((r) => r.id === routeId)!;
    const key = `${tab.tabId.txHash}#${tab.tabId.index}`;
    let rec = this.ledger.tabs.find((t) => t.tabId === key);
    if (!rec) this.ledger.tabs.push((rec = { tabId: key, route: routeId, voucherLovelace: "0", servedLovelace: "0", updatedAt: at }));
    const voucher = BigInt(rec.voucherLovelace) + BigInt(route.priceLovelace);
    Object.assign(rec, { voucherLovelace: voucher.toString(), servedLovelace: voucher.toString(), updatedAt: at, route: routeId });
    route.paidCalls++;
    route.recentCalls.unshift({ id: ++this.id, tabId: key, resource, priceLovelace: route.priceLovelace, voucherLovelace: voucher.toString(), at });
    route.recentCalls.splice(20);
    const hour = Math.floor(at / 3_600_000) * 3_600_000;
    const bucket = route.callsPerHour.find((h) => h.hour === hour);
    if (bucket) bucket.calls++;
    else route.callsPerHour.push({ hour, calls: 1 });
    this.ledger.asOf = Math.max(this.ledger.asOf, at);
    return voucher;
  }

  fetch = async (url: string | URL | Request) => {
    if (!String(url).includes("/ledger")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(this.ledger), { status: 200, headers: { "content-type": "application/json" } });
  };
}
