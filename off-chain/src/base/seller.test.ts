import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Server } from "node:http";
import { createSeller } from "./seller.js";

const PAY_TO = "0x000000000000000000000000000000000000dEaD";

describe("x402 seller (Base Sepolia)", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createSeller({ payTo: PAY_TO, price: "$0.001" }).listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => {
    server.close();
  });

  it("serves the free health route", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
  });

  it("answers 402 with Base Sepolia payment requirements when unpaid", async () => {
    const res = await fetch(`${base}/quote?item=coffee`);
    expect(res.status).toBe(402);
    const header = res.headers.get("PAYMENT-REQUIRED");
    expect(header).toBeTruthy();
    const req = JSON.parse(Buffer.from(header!, "base64").toString("utf8"));
    const accept = req.accepts[0];
    expect(accept.network).toBe("eip155:84532");
    expect(accept.payTo.toLowerCase()).toBe(PAY_TO.toLowerCase());
    expect(accept.amount).toBe("1000"); // $0.001 in 6-decimal USDC
  });
});
