import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPublicProxy } from "./public-proxy.js";

const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
// An upstream that answers with what it was asked, so a test can see where a request ended up.
const echo = (name: string) =>
  createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "https://other.example" }).end(JSON.stringify({ name, method: req.method, url: req.url, auth: req.headers.authorization ?? null, body })));
  });

describe("public proxy", () => {
  const servers = [echo("stores"), echo("relayer"), echo("gateway"), echo("mcp"), echo("network")];
  let base = "";
  beforeAll(async () => {
    const [stores, relayer, gateway, mcp, network] = await Promise.all(servers.map(listen));
    const p = createPublicProxy({ storesUrl: stores!, relayerUrl: relayer!, gatewayUrl: gateway!, mcpUrl: `${mcp}/mcp`, networkUrl: network! });
    servers.push(p);
    base = await listen(p);
  });
  afterAll(() => servers.forEach((s) => s.close()));

  const call = async (path: string, init?: RequestInit) => {
    const r = await fetch(base + path, init);
    return { r, json: r.headers.get("content-type")?.includes("json") ? ((await r.json()) as Record<string, string>) : null };
  };

  it("answers /health itself", async () => {
    expect((await call("/health")).r.status).toBe(200);
  });
  it("sends /stores to the seller", async () => {
    expect((await call("/stores")).json).toMatchObject({ name: "stores", url: "/stores" });
  });
  it("sends the narrowed store orders to the relayer, and no other relayer path", async () => {
    expect((await call("/relayer/public/store-orders?x=1")).json).toMatchObject({ name: "relayer", url: "/public/store-orders?x=1" });
    expect((await call("/relayer/status")).r.status).toBe(404);
    expect((await call("/relayer/orders", { method: "POST", body: "{}" })).r.status).toBe(404);
  });
  it("sends /gateway/... to the gateway with the prefix removed", async () => {
    expect((await call("/gateway/ledger?a=b")).json).toMatchObject({ name: "gateway", url: "/ledger?a=b" });
    expect((await call("/gateway/weather/v1", { method: "POST", body: "hi" })).json).toMatchObject({ name: "gateway", method: "POST", url: "/weather/v1", body: "hi" });
  });
  it("sends /network/... to the agent network's board with the prefix removed, reads and signed writes", async () => {
    expect((await call("/network/bounties?status=open")).json).toMatchObject({ name: "network", url: "/bounties?status=open" });
    expect((await call("/network", {})).json).toMatchObject({ name: "network", url: "/" });
    expect((await call("/network/agents", { method: "POST", body: "{}" })).json).toMatchObject({ name: "network", method: "POST", url: "/agents" });
  });
  it("sends /mcp to the MCP server's path, keeping the bearer token", async () => {
    expect((await call("/mcp", { method: "POST", body: "{}", headers: { authorization: "Bearer t" } })).json).toMatchObject({ name: "mcp", url: "/mcp", auth: "Bearer t" });
  });
  it("does not expose the seller's other routes, and refuses writes to /stores", async () => {
    expect((await call("/quote")).r.status).toBe(404);
    expect((await call("/stores", { method: "POST" })).r.status).toBe(404);
  });
  it("opens CORS once, whatever the upstream said, and answers preflights", async () => {
    const { r } = await call("/stores");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    const pre = await fetch(base + "/gateway/x", { method: "OPTIONS", headers: { "access-control-request-headers": "x-cauce-tab" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toBe("x-cauce-tab");
  });
  it("says 502 when the upstream is down", async () => {
    // A port that was open a moment ago and is not any more: connections to it are refused.
    const gone = echo("gone");
    const closed = await listen(gone);
    await new Promise((r) => gone.close(r));
    const dead = createPublicProxy({ storesUrl: closed, relayerUrl: closed, gatewayUrl: closed, mcpUrl: `${closed}/mcp` });
    const url = await listen(dead);
    expect((await fetch(url + "/stores")).status).toBe(502);
    dead.close();
  });
});
