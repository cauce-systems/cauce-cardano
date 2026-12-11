// The real adapter against a running devnet and gateway (#46 Done when: it
// passes providersAdapterContract against the devnet). Runs when the root .env
// names both, e.g. after `just -f devnet/Justfile dev` and
// `just -f off-chain/Justfile gateway-devnet`; skips otherwise (or when the
// gateway doesn't answer /health), so CI without them stays green.
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe } from "vitest";
import { providersAdapterContract } from "./adapterContract";
import { readerFor } from "./chain/reader";
import { createGatewayProviders } from "./gateway";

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
const indexerUrl = env.INDEXER_URL ?? "";
const gatewayUrl = env.GATEWAY_URL ?? "";

// A GATEWAY_URL left behind by a gateway that died is no reason to fail.
const gatewayUp =
  gatewayUrl !== "" &&
  (await fetch(`${gatewayUrl.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(2_000) }).then(
    (r) => r.ok,
    () => false,
  ));

describe.runIf(indexerUrl !== "" && gatewayUp)("against the devnet and a running gateway", () => {
  providersAdapterContract("gateway (devnet)", async () =>
    createGatewayProviders({ gatewayUrl, reader: readerFor({ kind: "devnet", url: indexerUrl }), chainLabel: "devnet", cacheMs: 0 }),
  );
});
