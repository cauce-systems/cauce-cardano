import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { BASE_SEPOLIA, BASE_SEPOLIA_USDC } from "../base/config.js";
import { atomicToUsd, PriceError, priceOf } from "./pricing.js";
import { cleanText } from "./text.js";
import type { McpContext } from "./context.js";
import { fail, ok } from "./result.js";

const MAX_PARAMS = 5;

/** The API's URL with the caller's parameters as a query string, nothing else. */
function resourceWith(base: string, params: Record<string, string>): string {
  const keys = Object.keys(params);
  if (keys.length > MAX_PARAMS) throw new Error(`At most ${MAX_PARAMS} parameters`);
  const url = new URL(base);
  for (const key of keys) {
    if (!/^[A-Za-z0-9_]{1,32}$/.test(key)) throw new Error(`Parameter name "${key}" must be letters, digits or underscore`);
    url.searchParams.set(key, cleanText(params[key], `Parameter ${key}`, 100));
  }
  return url.toString();
}

const ada = (lovelace: bigint) => `${lovelace / 1_000_000n}.${(lovelace % 1_000_000n).toString().padStart(6, "0")} ADA`;

export function registerQuote(server: McpServer, ctx: McpContext) {
  server.registerTool(
    "quote",
    {
      title: "Quote a purchase",
      description:
        "Get the price of one call to an API, in ADA, with the fees (2% at launch: 1% pool, 1% Cauce). The SERVER sets the " +
        "price: you only name the API. Nothing is spent. The quote is valid for a few minutes and can be used once. Next: buy.",
      inputSchema: z.object({
        apiId: z.string().describe("The id from search"),
        params: z.record(z.string(), z.string()).optional().describe("Query parameters for the API call, e.g. {\"item\":\"coffee\"}"),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ apiId, params }) => {
      const api = ctx.catalog.find((a) => a.id === apiId);
      if (!api) return fail(`There is no API with id "${apiId}". Use search.`);
      let resource: string;
      try {
        resource = resourceWith(api.resource, params ?? {});
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }

      // A shop's stock moves without us: read it again so a product sold out there is refused now.
      if (api.product) await ctx.refreshStock?.(api.product.storeId, api.product.sku);
      let want;
      try {
        want = await ctx.requirementFor(resource);
      } catch (error) {
        return fail(`Could not get the API's price: ${error instanceof Error ? error.message : String(error)}`);
      }
      // The seller can't change who gets paid, in what, or where, from what the provider registered.
      if (want.scheme !== "exact" || want.network !== BASE_SEPOLIA || want.asset.toLowerCase() !== BASE_SEPOLIA_USDC.toLowerCase()) {
        return fail("This API asks for a payment we don't support (only exact USDC on Base Sepolia).");
      }
      if (want.payTo.toLowerCase() !== api.payTo.toLowerCase()) {
        return fail("This API asks to be paid at an address other than the one its provider registered. Refusing.");
      }

      const settings = await ctx.settings();
      let price;
      try {
        price = priceOf({
          amountAtomic: want.amountAtomic,
          lovelacePerUsd: ctx.config.lovelacePerUsd,
          poolFeeBps: settings.poolFeeBps,
          cauceFeeBps: settings.cauceFeeBps,
          minPriceLovelace: ctx.config.minPriceLovelace,
          maxPriceLovelace: settings.maxOrderPrice,
        });
      } catch (error) {
        if (error instanceof PriceError) return fail(error.message);
        throw error;
      }

      const q = ctx.quotes.create({
        apiId: api.id,
        order: { resource, payTo: api.payTo, amountUsd: atomicToUsd(want.amountAtomic) },
        price,
        rate: ctx.config.lovelacePerUsd,
        ttlMs: ctx.config.quoteTtlMs,
      });
      return ok({
        quoteId: q.id,
        api: { id: api.id, name: api.name },
        amountUsd: q.order.amountUsd,
        price: { lovelace: price.priceLovelace.toString(), ada: ada(price.priceLovelace) },
        fees: { poolLovelace: price.poolFeeLovelace.toString(), cauceLovelace: price.cauceFeeLovelace.toString() },
        total: { lovelace: price.totalLovelace.toString(), ada: ada(price.totalLovelace) },
        priceSource: `fixed operator rate: ${ctx.config.lovelacePerUsd} lovelace per USD, set at startup (no live feed)`,
        expiresInSeconds: Math.floor(ctx.config.quoteTtlMs / 1000),
        next: "Show the person the total and, if they agree, call buy with this quoteId.",
      });
    },
  );
}
