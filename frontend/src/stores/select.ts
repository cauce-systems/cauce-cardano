// Which stores adapter to run, decided from what is configured. Pure, so it is
// unit-tested; index.ts applies it.
//
// The real one needs both the store seller (STORES_URL) and the relayer
// (RELAYER_URL) in the root .env, written by `just -f off-chain/Justfile stack`
// while it runs. With either blank the screen shows the sample data (golden
// rule 3).

export type StoresChoice = { kind: "live"; storesUrl: string; relayerUrl: string } | { kind: "sample"; reason: string };

function httpUrl(raw: string | undefined): string | undefined {
  const v = (raw ?? "").trim();
  if (!v) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return v.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

export function chooseStores(env: { storesUrl?: string; relayerUrl?: string }): StoresChoice {
  const storesUrl = httpUrl(env.storesUrl);
  const relayerUrl = httpUrl(env.relayerUrl);
  if (!storesUrl) return { kind: "sample", reason: "No store seller: STORES_URL is blank in .env" };
  if (!relayerUrl) return { kind: "sample", reason: "No relayer: RELAYER_URL is blank in .env" };
  return { kind: "live", storesUrl, relayerUrl };
}
