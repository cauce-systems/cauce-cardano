import type { Provider } from "../config";
import { rankHolders } from "./rank";
import { POINT_DISCOUNT_LOVELACE, POINTS_TOKEN_NAME_HEX, type PointsAdapter, type PointsReport } from "./types";

type Holder = { address: string; quantity: string };
type Fetch = typeof fetch;

// Reads the points' holders from the chain the dashboard is configured for:
// the devnet's and Blockfrost's `assets/{unit}/addresses`, or Koios'
// `asset_addresses`. Paged until a short page. Yaci Store (the devnet)
// numbers its pages from 0, Blockfrost from 1.
export function createChainPoints(opts: {
  provider: Provider;
  policyId: string;
  // Points inside open orders sit here; they aren't anyone's yet.
  settlementAddress?: string;
  // Replaces Koios's own address: in a browser, the dev server's relay
  // (Koios sends no CORS headers).
  koiosUrl?: string;
  fetch?: Fetch;
}): PointsAdapter {
  const f = opts.fetch ?? fetch;
  return {
    async getLeaderboard(): Promise<PointsReport> {
      const provider = opts.provider.kind === "koios" && opts.koiosUrl ? { ...opts.provider, url: opts.koiosUrl } : opts.provider;
      const holders = await readHolders(f, provider, opts.policyId);
      const entries = rankHolders(holders, opts.settlementAddress ? [opts.settlementAddress] : []);
      return {
        source: "chain",
        policyId: opts.policyId,
        entries,
        totalPoints: entries.reduce((s, e) => s + e.points, 0n),
        pointDiscountLovelace: POINT_DISCOUNT_LOVELACE,
      };
    },
  };
}

const PAGE = 100;

async function readHolders(f: Fetch, provider: Provider, policyId: string): Promise<Holder[]> {
  const unit = policyId + POINTS_TOKEN_NAME_HEX;
  const all: Holder[] = [];
  const first = provider.kind === "devnet" ? 0 : 1;
  for (let page = first; page < first + 50; page++) {
    let url: string;
    const headers: Record<string, string> = {};
    if (provider.kind === "koios") {
      url = `${provider.url}/asset_addresses?_asset_policy=${policyId}&_asset_name=${POINTS_TOKEN_NAME_HEX}&offset=${(page - first) * PAGE}&limit=${PAGE}`;
    } else {
      url = `${provider.url.replace(/\/$/, "")}/assets/${unit}/addresses?page=${page}&count=${PAGE}`;
      if (provider.kind === "blockfrost") headers.project_id = provider.projectId;
    }
    const res = await f(url, { headers });
    // An asset nobody minted yet: Blockfrost and Yaci answer 404.
    if (res.status === 404) return all;
    if (!res.ok) throw new Error(`Reading the points' holders failed: HTTP ${res.status}`);
    const body = (await res.json()) as { address?: string; payment_address?: string; quantity: string }[];
    for (const h of body) all.push({ address: h.address ?? h.payment_address ?? "", quantity: String(h.quantity) });
    if (body.length < PAGE) return all;
  }
  return all;
}
