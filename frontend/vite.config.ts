import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The shared ../.env is the connection seam (AGENTS.md golden rule 3). Only the
// two keys the dashboard needs are passed to the browser; everything else in
// that file stays on the machine.
export default defineConfig(({ mode }) => {
  const root = loadEnv(mode, "..", "");
  return {
    plugins: [react(), tailwindcss()],
    define: {
      __ROOT_ENV__: JSON.stringify({
        CARDANO_NETWORK: root.CARDANO_NETWORK ?? "",
        INDEXER_URL: root.INDEXER_URL ?? "",
      }),
    },
    server: { port: 5173 },
  };
});
