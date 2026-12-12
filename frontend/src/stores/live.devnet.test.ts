// The real adapter against a running stack (#93 Done when: it passes
// storesAdapterContract against the stack). Runs when the root .env names the
// store seller and the relayer, as `just -f off-chain/Justfile stack` writes
// them; skips otherwise, or when they don't answer, so CI stays green.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe } from "vitest";
import { storesAdapterContract } from "./adapterContract";
import { createLiveStores } from "./live";
import { chooseStores } from "./select";

function rootEnv(): Record<string, string> {
  const path = resolve(__dirname, "../../../.env");
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!.trim();
  }
  return out;
}

const env = { ...rootEnv(), ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v)) } as Record<string, string>;
const choice = chooseStores({ storesUrl: env.STORES_URL, relayerUrl: env.RELAYER_URL });

// A URL left behind by a stack that died is no reason to fail.
const up = async (url: string) => fetch(url, { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => false);
const running = choice.kind === "live" && (await up(`${choice.storesUrl}/stores`)) && (await up(`${choice.relayerUrl}/public/store-orders`));

describe.runIf(running)("against a running stack", () => {
  if (choice.kind === "live") storesAdapterContract("live (stack)", async () => createLiveStores({ storesUrl: choice.storesUrl, relayerUrl: choice.relayerUrl }));
});
