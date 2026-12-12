// A store's catalog from a WooCommerce shop's REST API (GET /wp-json/wc/v3/products), read with a
// read-only consumer key. The products become the same StoreProduct list the CSV import produces
// and go through storeFromProducts, so the seller, the catalog and the MCP tools treat them alike.
//
// What we assume, and write down so it can be checked:
//  - Prices are US dollars. The shop's currency is read from /data/currencies/current and anything
//    but USD is refused (a euro price read as dollars would misprice every sale). If the shop will
//    not say, we import with a warning.
//  - Only published, simple products are sold. Variable, grouped, external, draft, private and
//    pending products are skipped, each with a warning.
//  - The price is the shop's current price (a sale price when one is running), else the regular one.
//  - Stock: when the shop counts stock, that count (never below 0). When it does not (manage_stock
//    false) the shop has no number to give: "instock" becomes UNMANAGED_STOCK units, anything else
//    (out of stock, on backorder) becomes 0, because we never sell what the shop says it lacks.
//  - A product with no SKU gets "wc-<numeric id>". SKUs are lower-cased and anything but letters
//    and digits becomes a dash, to fit the ids the catalog allows.
//  - Everything the shop sends is untrusted text (agents read it): HTML is stripped, entities are
//    decoded to plain characters, whitespace is collapsed, control characters are refused.
//
// Unlike the CSV import, one bad product skips that product with a warning instead of failing the
// whole import. A CSV is a file the owner just wrote and can fix at the line we name; a live shop
// holds hundreds of products the owner did not prepare for us (drafts, odd SKUs, free items), and
// one oddity must not keep the other 99 off the shelf. If nothing at all can be imported, it fails.
//
// The key travels only in the Authorization header, over https (http only for localhost), is never
// put in a URL, an error message or a log line, and a redirect is an error so it cannot be sent on.

import { usdToAtomic } from "../relayer/order.js";
import { atomicToUsd } from "./pricing.js";
import { type ParsedStore, type StoreProduct, storeFromProducts } from "./store.js";
import { cleanText } from "./text.js";

/** Units we put on sale for a product the shop does not count but says is in stock. */
export const UNMANAGED_STOCK = 10;
/** Most pages of 100 products we read: a shop larger than this is refused rather than half-read. */
export const MAX_PAGES = 10;
const PER_PAGE = 100;
const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const ID = /^[a-z0-9][a-z0-9-]*$/;

export type WooConnection = {
  /** The shop's address, like https://shop.example (or https://example.org/shop for a sub-folder install). */
  url: string;
  consumerKey: string;
  consumerSecret: string;
  /** For tests. */
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  /** Largest answer accepted per request. */
  maxBytes?: number;
};

export type WooImport = ParsedStore & { warnings: string[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Text only: tags removed, entities decoded, whitespace collapsed. */
function plainText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[\s ]+/g, " ")
    .trim();
}

/** Shop text for a warning: control characters removed, cut short, so a shop can not shape our output. */
const shown = (v: unknown, max = 40): string => String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?").slice(0, max);

function stockOf(p: Record<string, unknown>): number {
  if (p.manage_stock === true) {
    // The shop counts this product: its number, or 0 when it gives none (never guess units we may not have).
    return typeof p.stock_quantity === "number" && Number.isFinite(p.stock_quantity) ? Math.max(0, Math.floor(p.stock_quantity)) : 0;
  }
  return p.stock_status === "instock" ? UNMANAGED_STOCK : 0;
}

/** Map one product of the API's answer, or throw why it can not be sold. */
function mapOne(p: Record<string, unknown>, seen: Set<string>): StoreProduct {
  if (p.status !== "publish") throw new Error(`status is "${shown(p.status)}", only published products are sold`);
  if (p.type !== "simple") throw new Error(`type is "${shown(p.type)}", only simple products are sold`);
  const name = cleanText(typeof p.name === "string" ? plainText(p.name) : p.name, "name", 80);

  const rawSku = typeof p.sku === "string" ? p.sku.trim() : "";
  const sku = rawSku === "" ? `wc-${String(p.id)}` : rawSku.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (sku.length === 0 || sku.length > 40 || !ID.test(sku)) throw new Error(`sku "${shown(rawSku)}" can not be turned into an id (letters, digits and dashes, at most 40)`);
  if (seen.has(sku)) throw new Error(`sku "${sku}" is not unique in this shop`);

  const rawPrice = [p.price, p.regular_price].map((v) => (typeof v === "string" ? v.trim() : "")).find((v) => v !== "") ?? "";
  if (rawPrice === "") throw new Error("it has no price");
  let atomic: bigint;
  try {
    atomic = usdToAtomic(rawPrice);
  } catch {
    throw new Error(`price "${shown(rawPrice)}" must be a plain number of dollars with at most 6 decimals`);
  }
  if (atomic <= 0n) throw new Error("the price must be more than zero");

  const text = [p.short_description, p.description].map((v) => (typeof v === "string" ? plainText(v) : "")).find((v) => v !== "") ?? name;
  let cut = text.slice(0, 499);
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1); // do not split a surrogate pair (an emoji)
  const description = cleanText(text.length > 500 ? `${cut}…` : text, "description", 500);

  seen.add(sku);
  return { sku, name, description, priceUsd: atomicToUsd(atomic), stock: stockOf(p) };
}

/** The sellable products of a /products answer, and a warning for each one skipped. */
export function mapWooProducts(raw: unknown[]): { products: StoreProduct[]; warnings: string[] } {
  if (!Array.isArray(raw)) throw new Error("The shop's answer is not a list of products");
  const products: StoreProduct[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const o = item as Record<string, unknown> | null;
    const label = o && typeof o === "object" && !Array.isArray(o) ? `product ${shown(o.id, 20)}${typeof o.sku === "string" && o.sku ? ` (${shown(o.sku)})` : ""}` : "an entry";
    try {
      if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("it is not a product object");
      products.push(mapOne(o, seen));
    } catch (e) {
      warnings.push(`Skipped ${label}: ${shown(e instanceof Error ? e.message : e, 200)}`);
    }
  }
  return { products, warnings };
}

function endpoint(o: WooConnection, path: string): URL {
  let base: URL;
  try {
    base = new URL(o.url);
  } catch {
    throw new Error("WC_URL is not a valid URL");
  }
  if (base.username || base.password) throw new Error("Do not put credentials in the shop URL; use the consumer key and secret");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (!(base.protocol === "https:" || (base.protocol === "http:" && local))) throw new Error("The shop URL must use https (http is allowed only for localhost)");
  base.search = "";
  base.hash = "";
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return new URL(`wp-json/wc/v3/${path}`, base);
}

async function getJson(o: WooConnection, url: URL): Promise<{ body: unknown; headers: Headers }> {
  const doFetch = o.fetch ?? globalThis.fetch;
  const limit = o.maxBytes ?? MAX_BYTES;
  const auth = `Basic ${Buffer.from(`${o.consumerKey}:${o.consumerSecret}`).toString("base64")}`;
  const what = url.pathname.replace(/^.*\/wp-json\/wc\/v3\//, "");
  let res: Response;
  try {
    res = await doFetch(url, { headers: { authorization: auth, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS) });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name;
    throw new Error(`Could not read ${what} from the shop (${cause})`);
  }
  if (!res.ok) {
    const hint = res.status === 401 || res.status === 403 ? ": check the consumer key and secret (read access is enough)" : "";
    throw new Error(`The shop answered ${res.status} for ${what}${hint}`);
  }
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > limit) throw new Error(`The shop's answer for ${what} is larger than ${limit} bytes`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error(`The shop's answer for ${what} is larger than ${limit} bytes`);
      }
      chunks.push(value);
    }
  }
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString("utf8")), headers: res.headers };
  } catch {
    throw new Error(`The shop's answer for ${what} is not JSON (is this a WooCommerce shop with the REST API on?)`);
  }
}

/** Read every product page of the shop. Refuses a shop that is not priced in dollars. */
export async function fetchWooProducts(o: WooConnection & { storeId?: string }): Promise<{ products: StoreProduct[]; warnings: string[] }> {
  const warnings: string[] = [];
  try {
    const { body } = await getJson(o, endpoint(o, "data/currencies/current"));
    const code = (body as { code?: unknown } | null)?.code;
    if (typeof code !== "string") throw new Error("no currency code");
    if (code !== "USD") throw new Error(`CURRENCY:${code}`);
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    if (m.startsWith("CURRENCY:")) throw new Error(`The shop is priced in ${m.slice(9).slice(0, 8)}; only USD shops can be imported`);
    if (/valid URL|must use https|credentials/.test(m)) throw e;
    warnings.push("Could not check the shop's currency; prices are taken as US dollars");
  }

  const raw: unknown[] = [];
  // The shop says how many pages there are (X-WP-TotalPages). If it does not, or says nonsense, keep
  // reading until a page comes back short, and say so.
  let totalPages: number | undefined;
  for (let page = 1; totalPages === undefined || page <= totalPages; page++) {
    if (page > MAX_PAGES) throw new Error(`The shop has more than ${MAX_PAGES} pages of ${PER_PAGE} products; this import reads at most ${MAX_PAGES * PER_PAGE}`);
    const url = endpoint(o, "products");
    url.searchParams.set("per_page", String(PER_PAGE));
    url.searchParams.set("page", String(page));
    const { body, headers } = await getJson(o, url);
    if (!Array.isArray(body)) throw new Error("The shop's answer is not a list of products");
    raw.push(...body);
    if (page === 1) {
      const said = Number(headers.get("x-wp-totalpages"));
      if (Number.isInteger(said) && said >= 1) {
        totalPages = said;
        if (totalPages > MAX_PAGES) throw new Error(`The shop has more than ${MAX_PAGES} pages of ${PER_PAGE} products; this import reads at most ${MAX_PAGES * PER_PAGE}`);
      } else {
        warnings.push("The shop did not say how many pages of products it has; reading until a page is not full");
      }
    }
    if (totalPages === undefined && body.length < PER_PAGE) totalPages = page;
  }
  const storeId = o.storeId;
  const mapped = mapWooProducts(raw);
  warnings.push(...mapped.warnings);
  // The seller's route id is "<store id>-<sku>", at most 64 characters (checked by the catalog).
  const products = storeId === undefined ? mapped.products : mapped.products.filter((p) => {
    const ok = `${storeId}-${p.sku}`.length <= 64;
    if (!ok) warnings.push(`Skipped ${shown(p.sku)}: too long for the store id "${shown(storeId, 32)}" (store id + sku at most 63 characters)`);
    return ok;
  });
  return { products, warnings };
}

/** Import a shop: its sellable products, as the catalog entries the stack sells, plus the warnings. */
export async function importWooStore(o: WooConnection & { storeId: string; payTo: string; baseUrl: string }): Promise<WooImport> {
  if (!ID.test(o.storeId) || o.storeId.length > 32) throw new Error("The store id may only use lowercase letters, digits and dashes (at most 32)");
  if (!/^0x[0-9a-fA-F]{40}$/.test(o.payTo)) throw new Error("payTo must be a 0x EVM address");
  const { products: fits, warnings } = await fetchWooProducts(o);
  if (fits.length === 0) throw new Error(`The shop has no products we can sell${warnings.length ? ` (${warnings.length} skipped, first: ${warnings[0]})` : ""}`);
  return { ...storeFromProducts({ storeId: o.storeId, payTo: o.payTo as `0x${string}`, baseUrl: o.baseUrl }, fits), warnings };
}
