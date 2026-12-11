import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { publishGatewayUrl, setEnvKey } from "./publish-env.js";

describe("publishing GATEWAY_URL in the root .env", () => {
  it("replaces the key in place and keeps every other line", () => {
    expect(setEnvKey("# c\nA=1\nGATEWAY_URL=\nB=2\n", "GATEWAY_URL", "http://x")).toBe("# c\nA=1\nGATEWAY_URL=http://x\nB=2\n");
  });

  it("appends the key when it is missing, and starts an empty file", () => {
    expect(setEnvKey("A=1", "GATEWAY_URL", "u")).toBe("A=1\nGATEWAY_URL=u\n");
    expect(setEnvKey("", "GATEWAY_URL", "u")).toBe("GATEWAY_URL=u\n");
  });

  it("writes and blanks it in a file", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-env-"));
    try {
      const path = join(dir, ".env");
      writeFileSync(path, "INDEXER_URL=\nGATEWAY_URL=\n");
      publishGatewayUrl("http://127.0.0.1:4040", path);
      expect(readFileSync(path, "utf8")).toBe("INDEXER_URL=\nGATEWAY_URL=http://127.0.0.1:4040\n");
      publishGatewayUrl("", path);
      expect(readFileSync(path, "utf8")).toBe("INDEXER_URL=\nGATEWAY_URL=\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
