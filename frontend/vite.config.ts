import { existsSync, readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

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

export default defineConfig(({ mode }) => {
  const root = loadEnv(mode, "..", "");
  return {
    plugins: [react(), tailwindcss()],
    define: {
      __ROOT_ENV__: JSON.stringify({
        CARDANO_NETWORK: root.CARDANO_NETWORK ?? "",
        INDEXER_URL: root.INDEXER_URL ?? "",
        GATEWAY_URL: root.GATEWAY_URL ?? "",
      }),
      __BLUEPRINT_TITLES__: JSON.stringify(blueprintTitles()),
    },
    server: { port: 5173 },
  };
});
