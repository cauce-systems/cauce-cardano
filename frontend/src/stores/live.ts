// The real stores adapter: the store seller's `GET /stores` (catalog, live
// stock, units sold) and the relayer's `GET /public/store-orders` (the ledger's
// store orders only, each with its `response`, the receipt {store, sku, name, priceUsd}).
//
// Everything read from the network is checked before it is shown: shapes,
// whole numbers, prices. A store's text is the store's own, so it is only ever
// rendered as text; here it is also stripped of control characters and cut.
// A reply that doesn't fit throws, and the screen says it couldn't read.
import { buildReport, type CatalogStore } from "./build";
import type { Purchase, StoresAdapter } from "./types";
import { isPrice } from "./usd";

export interface LiveStoresOptions {
  storesUrl: string;
  relayerUrl: string;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

// Orders that reached Base: the store has been paid. "released" is paid and settled on Cardano; "lost" was paid on
// Base but its release never landed (the pool absorbs it), and the store still has its money.
const SOLD_STATES = new Set(["paid", "released", "lost"]);
const HASH = /^[0-9a-f]{64}$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

class Unreadable extends Error {}

function text(v: unknown, what: string, max: number, allowEmpty = false): string {
  if (typeof v !== "string") throw new Unreadable(`${what} is not text`);
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
  if (!clean && !allowEmpty) throw new Unreadable(`${what} is empty`);
  return clean.slice(0, max);
}

function count(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new Unreadable(`${what} is not a whole number, 0 or more`);
  return v;
}

function record(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Unreadable(`${what} is not an object`);
  return v as Record<string, unknown>;
}

function list(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new Unreadable(`${what} is not a list`);
  return v;
}

// A product that doesn't pass is left out and counted, so one bad row doesn't hide the store. A store that
// doesn't pass (id, address, duplicates) still fails the read: there is nothing safe to show it under.
export function parseCatalog(body: unknown): { stores: CatalogStore[]; skipped: number } {
  const ids = new Set<string>();
  let skipped = 0;
  const stores = list(body, "The store list").map((raw, i) => {
    const s = record(raw, `Store ${i + 1}`);
    const storeId = text(s.storeId, "A store id", 64);
    if (!ID.test(storeId)) throw new Unreadable(`The store id "${storeId}" is not valid`);
    if (ids.has(storeId)) throw new Unreadable(`The store "${storeId}" is listed twice`);
    ids.add(storeId);
    if (typeof s.payTo !== "string" || !EVM_ADDRESS.test(s.payTo)) throw new Unreadable(`${storeId}: payTo is not an address`);
    const skus = new Set<string>();
    const products: CatalogStore["products"] = [];
    for (const rawP of list(s.products, `${storeId}: the products`)) {
      try {
        const p = record(rawP, `${storeId} product`);
        const sku = text(p.sku, "A sku", 64);
        if (skus.has(sku)) throw new Unreadable(`${storeId}: "${sku}" is listed twice`);
        if (!isPrice(p.priceUsd)) throw new Unreadable(`${storeId}/${sku}: the price is not a dollar amount`);
        const product = {
          sku,
          name: text(p.name, `${storeId}/${sku} name`, 120),
          description: typeof p.description === "string" ? text(p.description, "A description", 500, true) : "",
          priceUsd: p.priceUsd,
          stock: count(p.stock, `${storeId}/${sku} stock`),
          sold: count(p.sold, `${storeId}/${sku} sold`),
        };
        skus.add(sku);
        products.push(product);
      } catch (e) {
        if (!(e instanceof Unreadable)) throw e;
        skipped++;
      }
    }
    return { storeId, name: text(s.name ?? storeId, `${storeId} name`, 120), payTo: s.payTo, products };
  });
  return { stores, skipped };
}

// Entries that aren't a store purchase (an API call's answer, an unfinished
// order, a response that was cut) are skipped, not errors: the ledger holds
// every kind of order (the relayer already narrows it to store receipts).
export function parseSales(body: unknown): Purchase[] {
  const entries = list(body, "The relayer's store orders");
  const sales: Purchase[] = [];
  for (const raw of entries) {
    if (typeof raw !== "object" || raw === null) continue;
    const e = raw as Record<string, unknown>;
    if (typeof e.state !== "string" || !SOLD_STATES.has(e.state)) continue;
    if (typeof e.orderHash !== "string" || !HASH.test(e.orderHash)) continue;
    if (typeof e.updatedAt !== "number" || !Number.isFinite(e.updatedAt)) continue;
    if (typeof e.response !== "string") continue;
    let receipt: unknown;
    try {
      receipt = JSON.parse(e.response);
    } catch {
      continue;
    }
    if (typeof receipt !== "object" || receipt === null) continue;
    const r = receipt as Record<string, unknown>;
    if (typeof r.store !== "string" || !ID.test(r.store) || typeof r.sku !== "string" || !isPrice(r.priceUsd)) continue;
    try {
      sales.push({ orderHash: e.orderHash, storeId: r.store, sku: text(r.sku, "sku", 64), name: text(r.name ?? r.sku, "name", 120), priceUsd: r.priceUsd, at: e.updatedAt });
    } catch {
      continue;
    }
  }
  return sales;
}

export function createLiveStores({ storesUrl, relayerUrl, fetch: doFetch = fetch, now = Date.now, timeoutMs = 8_000 }: LiveStoresOptions): StoresAdapter {
  async function get(url: string): Promise<unknown> {
    const res = await doFetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new Unreadable(`${url} did not answer JSON`);
    }
  }
  return {
    async getStores() {
      const [catalog, orders] = await Promise.all([get(`${storesUrl}/stores`), get(`${relayerUrl}/public/store-orders`)]);
      const { stores, skipped } = parseCatalog(catalog);
      return buildReport("live", now(), stores, parseSales(orders), skipped);
    },
  };
}
