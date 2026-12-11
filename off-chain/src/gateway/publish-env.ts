// Publish the gateway's URL in the root .env (golden rule 3): whoever runs an
// endpoint writes its key while it runs, and blanks it when it stops. Readers
// (the dashboard) treat a blank GATEWAY_URL as "no gateway running".

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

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

/** Write GATEWAY_URL into `envPath` (default: the root .env, from off-chain/). */
export function publishGatewayUrl(url: string, envPath = resolve(process.cwd(), "..", ".env")): void {
  const text = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  writeFileSync(envPath, setEnvKey(text, GATEWAY_URL_KEY, url));
}
