// One public door for the stack. A host that gives a service one port (Railway) cannot expose the
// relayer, the stores, the gateway and the MCP server, which listen on their own. This forwards, by
// path, only what a browser or an agent needs, and nothing else:
//
//   GET  /health                      alive (for the host's health check)
//   GET  /stores                      the stores' catalog           -> the x402 seller
//   GET  /relayer/public/store-orders the orders, narrowed          -> the relayer
//   *    /gateway/...                 the API gateway               -> the gateway
//   *    /network/...                 the agent network's board     -> the board (writes are signed)
//   *    /mcp                         the MCP server (bearer token) -> the MCP server
//
// The relayer's order intake and /status, and the seller's paid routes, stay on the inside.

import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export type ProxyTargets = {
  /** The seller's origin: its `/stores` is public. */
  storesUrl: string;
  relayerUrl: string;
  gatewayUrl: string;
  /** The agent network's board. Optional: without it, /network is not served. */
  networkUrl?: string;
  /** The MCP server's URL, path included (`…/mcp`). */
  mcpUrl: string;
};

type Route = { method: (m: string) => boolean; match: (path: string) => string | null; target: string };

const get = (m: string) => m === "GET" || m === "HEAD" || m === "OPTIONS";
const any = () => true;

export function createPublicProxy(t: ProxyTargets): Server {
  const mcp = new URL(t.mcpUrl);
  const routes: Route[] = [
    { method: get, match: (p) => (p === "/stores" ? "/stores" : null), target: t.storesUrl },
    { method: get, match: (p) => (p === "/relayer/public/store-orders" ? "/public/store-orders" : null), target: t.relayerUrl },
    { method: any, match: (p) => (p === "/gateway" ? "/" : p.startsWith("/gateway/") ? p.slice("/gateway".length) : null), target: t.gatewayUrl },
    ...(t.networkUrl
      ? [{ method: any, match: (p: string) => (p === "/network" ? "/" : p.startsWith("/network/") ? p.slice("/network".length) : null), target: t.networkUrl }]
      : []),
    { method: any, match: (p) => (p === "/mcp" || p.startsWith("/mcp/") ? mcp.pathname + p.slice("/mcp".length) : null), target: mcp.origin },
  ];

  return createServer((req, res) => {
    const cors = (): void => {
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-methods", "GET, HEAD, POST, OPTIONS");
      res.setHeader("access-control-allow-headers", String(req.headers["access-control-request-headers"] ?? "*"));
      res.setHeader("access-control-expose-headers", "*");
    };
    const url = new URL(req.url ?? "/", "http://proxy.invalid");
    const method = req.method ?? "GET";

    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (method === "OPTIONS") {
      cors();
      res.writeHead(204).end();
      return;
    }
    for (const r of routes) {
      const path = r.match(url.pathname);
      if (path === null) continue;
      if (!r.method(method)) break;
      forward(req, res, new URL(r.target), path + url.search, cors);
      return;
    }
    cors();
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
  });
}

function forward(req: IncomingMessage, res: ServerResponse, target: URL, path: string, cors: () => void): void {
  const headers: IncomingHttpHeaders = { ...req.headers, host: target.host };
  // Hop-by-hop headers are about this connection, not the one to the upstream.
  for (const h of ["connection", "keep-alive", "proxy-connection", "te", "upgrade"]) delete headers[h];
  const up = request({ hostname: target.hostname, port: target.port, path, method: req.method, headers }, (upRes) => {
    cors();
    for (const [k, v] of Object.entries(upRes.headers)) {
      if (v !== undefined && !k.startsWith("access-control-")) res.setHeader(k, v);
    }
    res.writeHead(upRes.statusCode ?? 502);
    upRes.pipe(res);
  });
  up.on("error", () => {
    if (res.headersSent) return void res.destroy();
    cors();
    res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: "upstream unavailable" }));
  });
  res.on("close", () => up.destroy());
  req.pipe(up);
}
