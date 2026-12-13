// Which network adapter to run. The real one needs NETWORK_URL in the root
// .env, written by `just -f off-chain/Justfile stack` while it runs; blank, the
// screen shows sample data (golden rule 3).

export type NetworkChoice = { kind: "live"; networkUrl: string } | { kind: "sample"; reason: string };

export function chooseNetwork(env: { networkUrl?: string }): NetworkChoice {
  const v = (env.networkUrl ?? "").trim();
  if (!v) return { kind: "sample", reason: "No agent network board: NETWORK_URL is blank in .env" };
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { kind: "sample", reason: "NETWORK_URL is not an http(s) URL" };
  } catch {
    return { kind: "sample", reason: "NETWORK_URL is not a URL" };
  }
  return { kind: "live", networkUrl: v.replace(/\/+$/, "") };
}
