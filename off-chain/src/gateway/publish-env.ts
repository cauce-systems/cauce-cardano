// Publish the gateway's URL in the root .env (golden rule 3): whoever runs an
// endpoint writes its key while it runs, and blanks it when it stops. Readers
// (the dashboard) treat a blank GATEWAY_URL as "no gateway running".

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const GATEWAY_URL_KEY = "GATEWAY_URL";

/** `text` with `key=value` in place of any existing `key=` line, or appended. Every other line is kept. */
export function setEnvKey(text: string, key: string, value: string): string {
  const lines = text.length > 0 ? text.replace(/\n+$/, "").split("\n") : [];
  let found = false;
  const out = lines.map((line) => {
    if (!line.startsWith(`${key}=`)) return line;
    found = true;
    return `${key}=${value}`;
  });
  if (!found) out.push(`${key}=${value}`);
  return `${out.join("\n")}\n`;
}

/** The root .env: three levels up from off-chain/src/gateway/, wherever the process runs from. */
export const ROOT_ENV = fileURLToPath(new URL("../../../.env", import.meta.url));

/** Write GATEWAY_URL into `envPath` (default: the root .env). */
export function publishGatewayUrl(url: string, envPath = ROOT_ENV): void {
  const text = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  writeFileSync(envPath, setEnvKey(text, GATEWAY_URL_KEY, url));
}

/**
 * Publish `url` now, and blank it however the process ends: Ctrl-C, a kill,
 * a crash or a normal exit. A stale URL would point the dashboard at a dead
 * gateway. `onStop` runs on a signal, to stop the process's loops.
 */
export function publishGatewayUrlWhileRunning(url: string, onStop: () => void, envPath = ROOT_ENV): void {
  publishGatewayUrl(url, envPath);
  let blanked = false;
  const blank = () => {
    if (blanked) return;
    blanked = true;
    try {
      publishGatewayUrl("", envPath);
    } catch {
      /* nothing more to do while exiting */
    }
  };
  process.on("exit", blank);
  process.on("uncaughtException", (error) => {
    blank();
    console.error(error);
    process.exit(1);
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => (blank(), onStop()));
}

/**
 * Publish several keys (the stack's STORES_URL and RELAYER_URL) and blank them
 * when the process exits, however it ends. The caller handles its own signals;
 * a process that exits runs the "exit" handler.
 */
export function publishEnvKeysWhileRunning(values: Record<string, string>, envPath = ROOT_ENV): void {
  const write = (v: (key: string) => string) => {
    let text = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
    for (const key of Object.keys(values)) text = setEnvKey(text, key, v(key));
    writeFileSync(envPath, text);
  };
  write((k) => values[k]!);
  let blanked = false;
  process.on("exit", () => {
    if (blanked) return;
    blanked = true;
    try {
      write(() => "");
    } catch {
      /* nothing more to do while exiting */
    }
  });
}
