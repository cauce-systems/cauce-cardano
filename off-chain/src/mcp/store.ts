// A store's catalog from a CSV file: id,name,description,price_usd,stock.
// Each row becomes a product the store's x402 checkout sells (base/seller.ts)
// and an entry in the same catalog the MCP server already serves, so search,
// quote and buy treat a product like any other API: the price comes from the
// seller's 402, never from the agent or from this file at quote time.
//
// Strict on purpose: a store's text is read by agents (see text.ts), so a row
// with a control character, a bad price or a duplicate id is refused with the
// line it is on, rather than half-imported.

import { usdToAtomic } from "../relayer/order.js";
import type { Api } from "./catalog.js";
import { atomicToUsd } from "./pricing.js";
import { cleanText } from "./text.js";

export const STORE_CSV_HEADER = ["id", "name", "description", "price_usd", "stock"] as const;

export type StoreProduct = {
  sku: string;
  name: string;
  description: string;
  /** Exact decimal USD, at most 6 decimals, no trailing zeros ("12.5"). */
  priceUsd: string;
  /** Units for sale when the file was imported. */
  stock: number;
};

export type ParsedStore = { storeId: string; payTo: `0x${string}`; products: StoreProduct[]; apis: Api[] };

const ID = /^[a-z0-9][a-z0-9-]*$/;

/** RFC 4180 fields: commas split, double quotes wrap a field and "" is a quote inside one. Rows are returned with their line numbers. */
function readRows(text: string): { line: number; fields: string[] }[] {
  const rows: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false; // inside a quoted field
  let wasQuoted = false; // the current field started with a quote
  let line = 1;
  let rowLine = 1;
  const endField = () => {
    fields.push(field);
    field = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endField();
    if (!(fields.length === 1 && fields[0] === "")) rows.push({ line: rowLine, fields });
    fields = [];
    rowLine = line;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          const next = text[i + 1];
          if (next !== undefined && next !== "," && next !== "\n" && next !== "\r") throw new Error(`Line ${line}: text after a closing quote`);
        }
      } else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"') {
      if (field !== "" || wasQuoted) throw new Error(`Line ${line}: a quote in the middle of a field (wrap the whole field in quotes)`);
      quoted = true;
      wasQuoted = true;
    } else if (c === ",") {
      endField();
    } else if (c === "\r") {
      // CRLF: the \n ends the row
    } else if (c === "\n") {
      line++;
      endRow();
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error(`Line ${rowLine}: a quoted field is never closed (missing closing quote)`);
  if (field !== "" || fields.length > 0) endRow();
  return rows;
}

/**
 * The catalog entries for a list of products, whatever source they came from (a CSV, another importer).
 * Products must already be valid: sku and price as parseStoreCsv produces them.
 */
export function storeFromProducts(o: { storeId: string; payTo: `0x${string}`; baseUrl: string }, products: StoreProduct[]): ParsedStore {
  const apis: Api[] = products.map((p) => ({
    id: `${o.storeId}-${p.sku}`,
    name: p.name,
    description: p.description,
    resource: `${o.baseUrl.replace(/\/$/, "")}/store/${o.storeId}/products/${p.sku}`,
    payTo: o.payTo,
    product: { storeId: o.storeId, sku: p.sku, priceUsd: p.priceUsd, stock: p.stock },
  }));
  return { storeId: o.storeId, payTo: o.payTo, products, apis };
}

export function parseStoreCsv(text: string, o: { storeId: string; payTo: string; baseUrl: string }): ParsedStore {
  if (!ID.test(o.storeId) || o.storeId.length > 32) throw new Error("The store id may only use lowercase letters, digits and dashes (at most 32)");
  if (!/^0x[0-9a-fA-F]{40}$/.test(o.payTo)) throw new Error("payTo must be a 0x EVM address");
  const payTo = o.payTo as `0x${string}`;
  const rows = readRows(text.replace(/^﻿/, ""));
  if (rows.length === 0) throw new Error("The CSV is empty");
  const [head, ...body] = rows;
  if (head!.fields.map((f) => f.trim()).join(",") !== STORE_CSV_HEADER.join(",")) {
    throw new Error(`The CSV header must be exactly: ${STORE_CSV_HEADER.join(",")}`);
  }
  if (body.length === 0) throw new Error("The CSV has no products");

  const products: StoreProduct[] = [];
  const seen = new Set<string>();
  for (const { line, fields } of body) {
    const at = (e: unknown) => new Error(`Line ${line}: ${e instanceof Error ? e.message : String(e)}`);
    if (fields.length !== STORE_CSV_HEADER.length) throw at(`expected ${STORE_CSV_HEADER.length} columns, found ${fields.length}`);
    const [rawId, rawName, rawDescription, rawPrice, rawStock] = fields as [string, string, string, string, string];
    try {
      const sku = cleanText(rawId, "id", 40);
      if (!ID.test(sku)) throw new Error("id may only use lowercase letters, digits and dashes");
      if (`${o.storeId}-${sku}`.length > 64) throw new Error("id is too long for this store id (store id + id at most 63 characters)");
      if (seen.has(sku)) throw new Error(`id "${sku}" is not unique`);
      seen.add(sku);
      const name = cleanText(rawName, "name", 80);
      const description = cleanText(rawDescription, "description", 500);
      const price = rawPrice.trim();
      let atomic: bigint;
      try {
        atomic = usdToAtomic(price);
      } catch {
        throw new Error(`price_usd "${price}" must be a plain number of dollars with at most 6 decimals, like 12.50`);
      }
      if (atomic <= 0n) throw new Error("price_usd must be more than zero");
      const stockText = rawStock.trim();
      if (!/^\d+$/.test(stockText) || !Number.isSafeInteger(Number(stockText))) throw new Error(`stock "${stockText}" must be a whole number, 0 or more`);
      const stock = Number(stockText);
      const priceUsd = atomicToUsd(atomic);
      products.push({ sku, name, description, priceUsd, stock });
    } catch (e) {
      throw at(e);
    }
  }
  return storeFromProducts({ storeId: o.storeId, payTo, baseUrl: o.baseUrl }, products);
}
