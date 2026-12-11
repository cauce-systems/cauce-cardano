// The API gateway (#21): the tab side of the storefront. An agent that has
// opened a prepaid tab calls a provider's API through here, paying with
// signed vouchers instead of one transaction per call.
//
//   no voucher        -> 402 with the price and where to pay
//   valid voucher     -> the call is forwarded and its price counted as served
//   later, in batches -> the newest voucher is claimed on Cardano
//
// A voucher is cumulative and stays valid, so the gateway keeps, per tab, the
// newest voucher and how much of it was already spent on calls (store.ts).
// What it checks before serving, from the tab on the chain: the payee is this
// route's, the tab won't expire before the claim, the signature is the tab's
// agent's for this exact tab, and the tab can cover the amount (the owner can
// sign for more than is locked).

import { claimSplit, TAB_RESERVE, type TabDatum } from "../settlement.js";
import { verifyVoucher } from "../voucher-sign.js";
import type { TabStore } from "./store.js";

export type Route = {
  id: string;
  /** The provider's API, without a trailing path. */
  upstream: string;
  /** What one call costs, in lovelace. */
  priceLovelace: bigint;
  /** Who the tab must pay: the provider's key address (or the pool). */
  payee: string;
};

/** A tab as it sits on the chain now. */
export type TabView = { tab: TabDatum; lovelace: bigint; ref: { txHash: string; outputIndex: number } };

export type GatewayDeps = {
  now(): number;
  /** The settlement script hash: the voucher's domain separator. */
  settlementHash: string;
  poolAddress: string;
  /** Cauce's fee on a claim, in basis points, from the live Settings. */
  cauceFeeBps(): Promise<bigint>;
  /** The tab with this `tab_id` (`txHash#index`), wherever it sits now, or undefined. */
  lookupTab(tabId: string): Promise<TabView | undefined>;
  forward(req: Request, target: URL): Promise<Response>;
  /** Claim up to a cumulative voucher on Cardano. */
  claim(view: TabView, amount: bigint, signature: string): Promise<{ txHash: string }>;
  store: TabStore;
  /** Where this gateway's tabs and Settings live, for `/ledger` readers to check its numbers on the chain. */
  chainInfo?: LedgerChainInfo;
  log?: (line: string) => void;
};

export type LedgerChainInfo = {
  networkId: 0 | 1;
  settlementAddress: string;
  settlementHash: string;
  settingsAddress: string;
  settingsPolicy: string;
};

/** Calls per route in `/ledger`, by default and at most. */
export const LEDGER_RECENT = { default: 20, max: 100 } as const;
/** `/ledger` counts calls per hour over this window: enough for a 7-day chart in any time zone. */
export const LEDGER_HOURS_WINDOW_MS = 8 * 24 * 3_600_000;

export type GatewayConfig = {
  routes: Route[];
  /** Don't serve a tab that expires sooner: the claim must fit before `expiry`. */
  minExpiryMs: number;
  /** Claim when the unclaimed amount reaches this (spec: 5 ADA). */
  claimThreshold: bigint;
  /** ...or this long before expiry, if the payee gets at least `feeEnvelope` (spec: 1 hour, 1.5 ADA). */
  claimEarlyMs: number;
  feeEnvelope: bigint;
};

export type ClaimOutcome = { tabId: string; outcome: string; amount?: bigint };

/**
 * What `/ledger` shows of a call's path: its first segment only, "/…" for the
 * rest. A path can carry the caller's data (an email, a token), and /ledger is
 * public.
 */
export function publicResource(suffix: string): string {
  const [first, ...rest] = suffix.split("/").filter(Boolean);
  if (!first) return "/";
  return `/${first}${rest.length ? "/…" : ""}`;
}

const TAB_RE = /^[0-9a-f]{64}#\d+$/;
const VOUCHER_RE = /^(\d{1,30}):([0-9a-f]{128})$/;
/** Never forwarded to the provider: ours, or tied to the connection. */
const DROP_REQUEST = ["host", "connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-authorization", "content-length"];
/** Fetch has already decoded the body, so these would describe bytes we no longer hold. */
const DROP_RESPONSE = ["connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "content-encoding", "content-length"];

const json = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export class Gateway {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: GatewayDeps,
    private readonly config: GatewayConfig,
  ) {}

  private log(line: string) {
    this.deps.log?.(`[gateway] ${line}`);
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/health") return json(200, { ok: true });
    if (url.pathname === "/ledger") {
      if (req.method !== "GET") return json(405, { error: "GET only" });
      return this.ledger(url);
    }
    if (url.pathname === "/routes") {
      return json(200, { routes: this.config.routes.map((r) => ({ id: r.id, priceLovelace: r.priceLovelace, payee: r.payee })) });
    }
    const m = /^\/g\/([a-z0-9-]+)(\/.*)?$/.exec(url.pathname);
    const route = m ? this.config.routes.find((r) => r.id === m[1]) : undefined;
    if (!m || !route) return json(404, { error: "No such route" });

    const target = this.targetFor(route, m[2] ?? "", url.search);
    if (!target) return json(400, { error: "That path is not allowed" });

    const tabHeader = req.headers.get("x-cauce-tab");
    const voucherHeader = req.headers.get("x-cauce-voucher");
    if (!tabHeader && !voucherHeader) return this.paymentRequired(route, "Payment required");
    const vm = voucherHeader ? VOUCHER_RE.exec(voucherHeader) : null;
    if (!tabHeader || !TAB_RE.test(tabHeader) || !vm) {
      return json(400, { error: "Send X-Cauce-Tab: <txHash>#<index> and X-Cauce-Voucher: <cumulative lovelace>:<signature hex>" });
    }
    const amount = BigInt(vm[1]!);
    const signature = vm[2]!;

    // One call at a time per tab: two calls must not both spend the same room in one voucher.
    const previous = this.locks.get(tabHeader) ?? Promise.resolve();
    const run = previous.then(() => this.serve(route, target, req, tabHeader, amount, signature, publicResource(m[2] ?? "")));
    this.locks.set(tabHeader, run.catch(() => undefined));
    return run;
  }

  private paymentRequired(route: Route, error: string, extra: Record<string, unknown> = {}): Response {
    return json(
      402,
      {
        error,
        route: route.id,
        price: { lovelace: route.priceLovelace },
        payee: route.payee,
        howToPay: "Open a tab that pays this payee, then send X-Cauce-Tab and X-Cauce-Voucher (a cumulative voucher) with each call",
        ...extra,
      },
      { "x-cauce-price": route.priceLovelace.toString() },
    );
  }

  /** The upstream URL for a request, or null when the path could leave the registered upstream. */
  private targetFor(route: Route, suffix: string, search: string): URL | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(suffix);
    } catch {
      return null;
    }
    if (/%2f|%5c/i.test(suffix) || suffix.includes("//") || decoded.split(/[/\\]/).some((s) => s === ".." || s === ".")) return null;
    const base = new URL(route.upstream);
    const target = new URL(route.upstream);
    target.pathname = base.pathname.replace(/\/$/, "") + suffix;
    target.search = search;
    const basePath = base.pathname.replace(/\/$/, "");
    if (target.origin !== base.origin || !target.pathname.startsWith(basePath)) return null;
    return target;
  }

  private async serve(route: Route, target: URL, req: Request, tabId: string, amount: bigint, signature: string, resource: string): Promise<Response> {
    const { deps, config } = this;
    const view = await deps.lookupTab(tabId);
    if (!view) return this.paymentRequired(route, "That tab was not found on the chain (yet): open one, or wait for it to land");
    if (view.tab.payee !== route.payee) return json(403, { error: "This tab's payee is not this route's payee" });
    if (Number(view.tab.expiry) - deps.now() < config.minExpiryMs) {
      return this.paymentRequired(route, "This tab expires too soon to be claimed: open a new one");
    }
    const voucher = { scriptHash: deps.settlementHash, payee: view.tab.payee, tabId: view.tab.tabId, amount };
    if (!verifyVoucher(voucher, view.tab.agentVkey, signature)) {
      return json(403, { error: "The voucher is not signed by this tab's agent for this tab, payee and amount" });
    }
    if (amount <= view.tab.claimed) return this.paymentRequired(route, "That voucher is not above what was already claimed");
    // Rule 7 of Claim, for either kind of payee: amount - claimed <= v - reserve - fees.
    if (amount - view.tab.claimed > view.lovelace - TAB_RESERVE - view.tab.fees) {
      return this.paymentRequired(route, "The tab can't cover that voucher: its balance is lower than the amount signed");
    }

    const now = deps.now();
    const record = deps.store.keepVoucher(tabId, amount, signature, now);
    const needed = record.served + route.priceLovelace;
    if (record.voucherAmount < needed) {
      return this.paymentRequired(route, "The voucher doesn't cover this call: send a higher cumulative voucher", { minVoucher: needed });
    }

    // Count the call first, give it back if it fails: a failed call is never charged.
    deps.store.addServed(tabId, route.priceLovelace, now);
    let upstream: Response;
    try {
      upstream = await deps.forward(this.upstreamRequest(req, target), target);
    } catch (error) {
      deps.store.addServed(tabId, -route.priceLovelace, deps.now());
      this.log(`${route.id} ${tabId}: upstream failed: ${error instanceof Error ? error.message : String(error)}`);
      return json(504, { error: "The API did not answer. You were not charged." });
    }
    if (upstream.status >= 500) {
      deps.store.addServed(tabId, -route.priceLovelace, deps.now());
      return json(502, { error: "The API failed. You were not charged." });
    }
    const ok = upstream.status >= 200 && upstream.status < 300;
    if (!ok) deps.store.addServed(tabId, -route.priceLovelace, deps.now());
    else deps.store.addCall({ tabId, route: route.id, resource, priceLovelace: route.priceLovelace, voucherAmount: record.voucherAmount, at: now });
    const served = deps.store.get(tabId)!.served;
    const headers = new Headers(upstream.headers);
    for (const name of DROP_RESPONSE) headers.delete(name);
    headers.set("x-cauce-served", served.toString());
    headers.set("x-cauce-min-next-voucher", (served + route.priceLovelace).toString());
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  /**
   * What the gateway knows that the chain doesn't, for the dashboard (#46):
   * per route, its paid calls (count, the newest, per hour for 8 days), and
   * per tab, the newest voucher and what was served against it. Read-only and
   * public (CORS open): no voucher signatures, no upstream URLs, no query
   * strings. A reader checks these numbers against the tabs on the chain.
   */
  private ledger(url: URL): Response {
    const { deps, config } = this;
    const asked = Number(url.searchParams.get("recent") ?? LEDGER_RECENT.default);
    const limit = Number.isInteger(asked) && asked >= 0 ? Math.min(asked, LEDGER_RECENT.max) : LEDGER_RECENT.default;
    const now = deps.now();
    const since = now - LEDGER_HOURS_WINDOW_MS;
    const tabRoutes = deps.store.tabRoutes();
    const body = {
      asOf: now,
      chain: deps.chainInfo ?? null,
      routes: config.routes.map((r) => ({
        id: r.id,
        priceLovelace: r.priceLovelace,
        payee: r.payee,
        paidCalls: deps.store.callCount(r.id),
        recentCalls: deps.store.recentCalls(r.id, limit).map((c) => ({
          id: c.id,
          tabId: c.tabId,
          resource: c.resource,
          priceLovelace: c.priceLovelace,
          voucherLovelace: c.voucherAmount,
          at: c.at,
        })),
        callsPerHour: deps.store.callsPerHour(r.id, since),
      })),
      tabs: deps.store.all().map((t) => ({
        tabId: t.tabId,
        route: tabRoutes.get(t.tabId) ?? null,
        voucherLovelace: t.voucherAmount,
        servedLovelace: t.served,
        updatedAt: t.updatedAt,
      })),
    };
    return json(200, body, { "access-control-allow-origin": "*", "cache-control": "no-store" });
  }

  /** The request as the provider sees it: no tab or voucher, no connection headers. */
  private upstreamRequest(req: Request, target: URL): Request {
    const headers = new Headers(req.headers);
    for (const name of [...DROP_REQUEST, "x-cauce-tab", "x-cauce-voucher"]) headers.delete(name);
    const hasBody = !["GET", "HEAD"].includes(req.method);
    return new Request(target, { method: req.method, headers, ...(hasBody ? { body: req.body, duplex: "half" } : {}) } as RequestInit);
  }

  /**
   * Claim what is due (spec › Claim batching): the newest voucher of every tab
   * whose unclaimed amount reached the threshold, or that is within the early
   * window of its expiry and pays the payee at least the fee envelope. Returns
   * only the tabs it acted on or had to skip.
   */
  async claimDue(): Promise<ClaimOutcome[]> {
    // One claim pass at a time: the background loop and a manual call both reach here, and two
    // passes would build a claim from the same tab UTxO, so the second always loses the race.
    this.claiming ??= this.claimPass().finally(() => {
      this.claiming = undefined;
    });
    return this.claiming;
  }

  private claiming: Promise<ClaimOutcome[]> | undefined;

  private async claimPass(): Promise<ClaimOutcome[]> {
    const { deps, config } = this;
    const out: ClaimOutcome[] = [];
    const records = deps.store.all();
    if (records.length === 0) return out;
    const feeBps = await deps.cauceFeeBps();
    for (const rec of records) {
      try {
        const view = await deps.lookupTab(rec.tabId);
        if (!view) {
          out.push({ tabId: rec.tabId, outcome: "skipped:tab-not-on-chain" });
          continue;
        }
        const left = Number(view.tab.expiry) - deps.now();
        if (left <= 0) {
          out.push({ tabId: rec.tabId, outcome: "skipped:tab-expired" });
          continue;
        }
        if (rec.voucherAmount <= view.tab.claimed) continue;
        const split = claimSplit(view.tab, rec.voucherAmount, feeBps, deps.poolAddress);
        const reachedThreshold = split.delta >= config.claimThreshold;
        const closeToExpiry = left <= config.claimEarlyMs && split.out >= config.feeEnvelope;
        if (!reachedThreshold && !closeToExpiry) continue;
        const { txHash } = await deps.claim(view, rec.voucherAmount, rec.signature);
        this.log(`claimed ${rec.voucherAmount} on ${rec.tabId}: ${txHash}`);
        out.push({ tabId: rec.tabId, outcome: "claimed", amount: rec.voucherAmount });
      } catch (error) {
        out.push({ tabId: rec.tabId, outcome: `failed:${error instanceof Error ? error.message : String(error)}` });
      }
    }
    return out;
  }
}
