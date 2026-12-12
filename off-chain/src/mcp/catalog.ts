// The APIs an agent can buy from. A provider registers an API once; the buyer
// only ever refers to it by id, so the URL, the recipient and the description
// the agent sees are the ones the provider registered.

import { cleanText } from "./text.js";

export type Api = {
  id: string;
  name: string;
  description: string;
  /** The x402 endpoint, without the per-call parameters. */
  resource: string;
  /** The Base address the provider is paid at. A seller that asks for another address is refused. */
  payTo: `0x${string}`;
  /** If the provider also sells this API per call through the gateway (a prepaid tab), the gateway's route id. */
  gatewayRoute?: string;
  /** Set when the entry is a product of a store's CSV catalog (store.ts). The price here is what the file said at import: the quote asks the seller. */
  product?: { storeId: string; sku: string; priceUsd: string; stock: number };
};

function parseProduct(value: unknown): NonNullable<Api["product"]> {
  const p = value as Record<string, unknown> | null;
  if (typeof p !== "object" || p === null) throw new Error("product must be a JSON object");
  const storeId = cleanText(p.storeId, "product.storeId", 32);
  const sku = cleanText(p.sku, "product.sku", 40);
  const priceUsd = cleanText(p.priceUsd, "product.priceUsd", 20);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(storeId) || !/^[a-z0-9][a-z0-9-]*$/.test(sku)) throw new Error("product ids may only use lowercase letters, digits and dashes");
  if (!/^\d+(\.\d{1,6})?$/.test(priceUsd)) throw new Error("product.priceUsd must be a decimal with at most 6 decimals");
  if (typeof p.stock !== "number" || !Number.isSafeInteger(p.stock) || p.stock < 0) throw new Error("product.stock must be a whole number, 0 or more");
  return { storeId, sku, priceUsd, stock: p.stock };
}

export function parseApi(value: unknown): Api {
  const v = value as Record<string, unknown> | null;
  if (typeof v !== "object" || v === null) throw new Error("An API must be a JSON object");
  const id = cleanText(v.id, "id", 64);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("id may only use lowercase letters, digits and dashes");
  const resource = cleanText(v.resource, "resource", 512);
  if (!/^https?:\/\//.test(resource)) throw new Error("resource must be an http(s) URL");
  const payTo = cleanText(v.payTo, "payTo", 42);
  if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error("payTo must be a 0x EVM address");
  const gatewayRoute = v.gatewayRoute === undefined ? undefined : cleanText(v.gatewayRoute, "gatewayRoute", 64);
  if (gatewayRoute !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(gatewayRoute)) {
    throw new Error("gatewayRoute may only use lowercase letters, digits and dashes");
  }
  const product = v.product === undefined ? undefined : parseProduct(v.product);
  return {
    id,
    ...(gatewayRoute ? { gatewayRoute } : {}),
    ...(product ? { product } : {}),
    name: cleanText(v.name, "name", 80),
    description: cleanText(v.description, "description", 500),
    resource,
    payTo: payTo as `0x${string}`,
  };
}

export function parseCatalog(value: unknown): Api[] {
  if (!Array.isArray(value)) throw new Error("The catalog must be a JSON array");
  const apis = value.map(parseApi);
  if (new Set(apis.map((a) => a.id)).size !== apis.length) throw new Error("API ids must be unique");
  return apis;
}

/** Every word of the query must appear in the name, description or id (case-insensitive). */
export function searchApis(catalog: Api[], query: string, limit = 10): Api[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return catalog
    .filter((api) => {
      const haystack = `${api.id} ${api.name} ${api.description}`.toLowerCase();
      return words.every((w) => haystack.includes(w));
    })
    .slice(0, limit);
}
