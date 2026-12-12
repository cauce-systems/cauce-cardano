import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { publishEnvKeysWhileRunning, publishGatewayUrl, setEnvKey } from "./publish-env.js";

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

describe("publishing several keys while the stack runs", () => {
  function run(body: (path: string, on: Record<string, () => void>) => void) {
    const dir = mkdtempSync(join(tmpdir(), "stack-env-"));
    const on: Record<string, () => void> = {};
    const spy = vi.spyOn(process, "on").mockImplementation(((event: string, fn: () => void) => {
      on[event] = fn;
      return process;
    }) as never);
    try {
      body(join(dir, ".env"), on);
    } finally {
      spy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("writes STORES_URL and RELAYER_URL, then blanks both on exit", () =>
    run((path, on) => {
      writeFileSync(path, "GATEWAY_URL=g\nSTORES_URL=\n");
      publishEnvKeysWhileRunning({ STORES_URL: "http://s", RELAYER_URL: "http://r" }, path);
      expect(readFileSync(path, "utf8")).toBe("GATEWAY_URL=g\nSTORES_URL=http://s\nRELAYER_URL=http://r\n");
      on.exit!();
      expect(readFileSync(path, "utf8")).toBe("GATEWAY_URL=g\nSTORES_URL=\nRELAYER_URL=\n");
    }));

  it("also blanks them on SIGHUP, then exits", () =>
    run((path, on) => {
      writeFileSync(path, "A=1\n");
      publishEnvKeysWhileRunning({ STORES_URL: "http://s" }, path);
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      try {
        on.SIGHUP!();
        expect(readFileSync(path, "utf8")).toBe("A=1\nSTORES_URL=\n");
        expect(exit).toHaveBeenCalledWith(129);
      } finally {
        exit.mockRestore();
      }
    }));

  it("writes atomically (no temp file left) and keeps the file's mode", () =>
    run((path, on) => {
      writeFileSync(path, "A=1\n");
      chmodSync(path, 0o600);
      publishEnvKeysWhileRunning({ STORES_URL: "http://s" }, path);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      on.exit!();
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readdirSync(dirname(path))).toEqual([".env"]);
    }));
});
