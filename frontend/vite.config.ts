import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type ProxyOptions, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The shared ../.env is the connection seam (AGENTS.md golden rule 3). Only the
// keys the dashboard needs are passed to the browser; everything else in that
// file stays on the machine.
//
// The blueprint (golden rule 1) may be absent (golden rule 2): only the titles
// of its validators reach the browser, or null when there is none.
function blueprintTitles(): string[] | null {
  const path = new URL("../blueprint/plutus.json", import.meta.url);
  if (!existsSync(path)) return null;
  try {
    const { validators } = JSON.parse(readFileSync(path, "utf8")) as { validators?: { title?: string }[] };
    return (validators ?? []).map((v) => v.title ?? "");
  } catch {
    return null;
  }
}

// Koios answers without CORS headers, so a browser can't read it directly.
// The dev and preview servers relay /koios/<network>/… to it (KOIOS_PROXY in
// src/pool/chain.ts). Mesh's KoiosProvider sends "Bearer undefined" when it
// has no token; Koios refuses that, so the relay drops the header.
const koiosProxy: Record<string, ProxyOptions> = Object.fromEntries(
  (["preprod", "preview", "mainnet"] as const).map((network) => [
    `/koios/${network}`,
    {
      target: `https://${network === "mainnet" ? "api" : network}.koios.rest`,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(`/koios/${network}`, ""),
      configure: (proxy) => proxy.on("proxyReq", (req) => req.removeHeader("authorization")),
    },
  ]),
);

export default defineConfig(({ mode }) => {
  const root = loadEnv(mode, "..", "");
  return {
    // MeshJS, which the pool adapter builds transactions with, expects Node's
    // Buffer, process and global in the browser.
    // Not under vitest, whose tests run in Node and have the real modules.
    plugins: [
      react(),
      tailwindcss(),
      !process.env.VITEST &&
        nodePolyfills({
          include: ["buffer", "process", "stream", "events", "util", "crypto"],
          globals: { Buffer: true, global: true, process: true },
        }),
    ],
    define: {
      __ROOT_ENV__: JSON.stringify({
        CARDANO_NETWORK: root.CARDANO_NETWORK ?? "",
        INDEXER_URL: root.INDEXER_URL ?? "",
        GATEWAY_URL: root.GATEWAY_URL ?? "",
        STORES_URL: root.STORES_URL ?? "",
        RELAYER_URL: root.RELAYER_URL ?? "",
        NETWORK_URL: root.NETWORK_URL ?? "",
      }),
      __BLUEPRINT_TITLES__: JSON.stringify(blueprintTitles()),
    },
    // The pool adapter builds its transactions with the off-chain library
    // (D-02), linked from ../off-chain. One copy of MeshJS for both, and the
    // dev server may serve the library's built files.
    // The polyfills' shims are also injected into the library's files, which
    // resolve from ../off-chain: point them at this component's copy.
    resolve: {
      dedupe: ["@meshsdk/core", "@meshsdk/common", "@meshsdk/core-cst", "@meshsdk/transaction"],
      alias: Object.fromEntries(
        ["buffer", "global", "process"].map((shim) => [
          `vite-plugin-node-polyfills/shims/${shim}`,
          fileURLToPath(new URL(`./node_modules/vite-plugin-node-polyfills/shims/${shim}`, import.meta.url)),
        ]),
      ),
    },
    server: {
      port: 5173,
      fs: { allow: [searchForWorkspaceRoot(process.cwd()), "../off-chain/dist", "../off-chain/deployments"] },
      proxy: koiosProxy,
    },
    preview: { proxy: koiosProxy },
  };
});
