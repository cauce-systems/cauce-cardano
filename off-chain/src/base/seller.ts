// A tiny x402 seller on Base Sepolia: the API the demo buys from (#18).
// GET /quote?item=<name> costs PRICE in test USDC and returns a JSON receipt.
// A call without a valid payment gets HTTP 402 plus the payment requirements.

import express, { type Express } from "express";
import { paymentMiddleware } from "@x402/express";
import { x402ResourceServer, HTTPFacilitatorClient } from "@x402/core/server";
import { registerExactEvmScheme } from "@x402/evm/exact/server";
import { BASE_SEPOLIA, DEFAULT_FACILITATOR_URL } from "./config.js";

export interface SellerOptions {
  /** EVM address that receives the USDC. */
  payTo: `0x${string}`;
  /** Dollar price, e.g. "$0.001". */
  price?: string;
  facilitatorUrl?: string;
}

export function createSeller(opts: SellerOptions): Express {
  const price = opts.price ?? "$0.001";
  const facilitator = new HTTPFacilitatorClient({
    url: opts.facilitatorUrl ?? DEFAULT_FACILITATOR_URL,
  });
  const server = registerExactEvmScheme(new x402ResourceServer(facilitator), {
    networks: [BASE_SEPOLIA],
  });

  const app = express();
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use(
    paymentMiddleware(
      {
        "GET /quote": {
          accepts: { scheme: "exact", price, network: BASE_SEPOLIA, payTo: opts.payTo },
          description: "Cauce demo API: a priced quote for an item",
          mimeType: "application/json",
        },
      },
      server,
    ),
  );
  app.get("/quote", (req, res) => {
    // Echo what was asked (string parameters only), so a caller sees its own question answered.
    const asked = Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === "string"));
    const item = typeof req.query.item === "string" ? req.query.item : "unknown";
    res.json({ item, ...asked, price, paidAt: new Date().toISOString() });
  });
  return app;
}
