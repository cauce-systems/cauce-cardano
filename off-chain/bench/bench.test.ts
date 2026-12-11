import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as httpRequest, type Server } from "node:http";
import { AddressInfo } from "node:net";

import { MeshWallet } from "@meshsdk/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { adaToLovelace, Bench } from "./bench.js";
import { benchConfigFrom } from "./config.js";
import { explainError } from "./errors.js";

// A bech32 secret key is its prefix, a "1", then data. Matching the prefix alone ("xsk") also
// matches a random address that happens to contain those three letters, which failed CI once;
// no address can have "xsk1", because "1" is never in bech32 data.
const SECRET_KEY = /(xprv|xsk|ed25519e?_sk|root_x?sk)1[02-9ac-hj-np-z]{10}/i;

describe("bench config", () => {
  it("refuses mainnet", () => {
    expect(() => benchConfigFrom({ CARDANO_NETWORK: "mainnet" }, {})).toThrow(/refuses mainnet/);
  });

  it("uses the devnet ../.env names, with its explorer and faucet", () => {
    const c = benchConfigFrom(
      { CARDANO_NETWORK: "preprod", INDEXER_URL: "http://localhost:8080/api/v1/", YACI_ADMIN_URL: "http://localhost:10000" },
      { MNEMONIC: "the preprod words" },
    );
    expect(c.label).toBe("devnet");
    expect(c.provider).toEqual({ kind: "yaci", url: "http://localhost:8080/api/v1/", adminUrl: "http://localhost:10000" });
    expect(c.missing).toEqual([]);
    expect(c.mnemonic).toBeNull(); // a throwaway one is generated, even with a preprod MNEMONIC set
  });

  it("on preprod says what's missing instead of failing", () => {
    const c = benchConfigFrom({ CARDANO_NETWORK: "preprod", INDEXER_URL: "" }, {});
    expect(c.label).toBe("preprod");
    expect(c.provider).toBeNull();
    expect(c.missing.join(" ")).toMatch(/DEMETER_API_KEY/);
    expect(c.missing.join(" ")).toMatch(/MNEMONIC in off-chain\/\.env\.local/);
    expect(c.explorer("ab")).toBe("https://preprod.cardanoscan.io/transaction/ab");
  });

  it("reads the mnemonic only from the secrets file, never from the process environment", () => {
    vi.stubEnv("MNEMONIC", "from the shell");
    try {
      expect(benchConfigFrom({ CARDANO_NETWORK: "preprod" }, {}).mnemonic).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("adaToLovelace", () => {
  it("parses ADA with up to 6 decimals", () => {
    expect(adaToLovelace("12.5")).toBe(12_500_000n);
    expect(adaToLovelace("0.000001")).toBe(1n);
    expect(adaToLovelace(" 3 ")).toBe(3_000_000n);
  });
  it.each(["", "-1", "1.0000001", "1e6", "abc"])("refuses %j", (v) => {
    expect(() => adaToLovelace(v)).toThrow(/ADA amount/);
  });
});

describe("explainError", () => {
  it("passes the builders' own refusals through", () => {
    expect(explainError(new Error("Too early: the deadline hasn't passed yet")).reason).toMatch(/^Too early/);
  });
  it("explains a lost race", () => {
    expect(explainError(new Error("BadInputsUTxO")).reason).toMatch(/spent that UTxO first/);
  });
  it("explains a validator refusal and keeps the raw error", () => {
    const e = explainError(new Error("Tx evaluation failed: script evaluation failed"));
    expect(e.reason).toMatch(/validator refused/);
    expect(e.raw).toMatch(/Tx evaluation failed/);
  });
  it("tells a missing plain-ADA UTxO apart from missing ADA", () => {
    expect(explainError(new Error("The owner has no ADA-only UTxO to use as a seed")).reason).toMatch(/only ADA \(no tokens/);
    expect(explainError(new Error("INSUFFICIENT_FUNDS")).reason).toMatch(/doesn't have enough ADA/);
  });
  it("explains an unreachable chain", () => {
    expect(explainError(new TypeError("fetch failed")).reason).toMatch(/Can't reach the chain/);
    // Mesh's provider reports a missing response this way under Node.
    expect(explainError(new ReferenceError("XMLHttpRequest is not defined")).reason).toMatch(/Can't reach the chain/);
  });
});

describe("the bench never shows its keys", () => {
  const words = MeshWallet.brew() as string[];
  let server: Server;
  let base: string;
  const logged: string[] = [];

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation((...a) => void logged.push(a.join(" ")));
    vi.spyOn(console, "error").mockImplementation((...a) => void logged.push(a.join(" ")));
    // Preprod with a mnemonic but no chain: every action fails, which is what
    // most likely echoes inputs back.
    const bench = new Bench(benchConfigFrom({ CARDANO_NETWORK: "preprod" }, { MNEMONIC: words.join(" ") }));
    server = createServer((req, res) => void bench.handle(req, res, `${import.meta.dirname}/public`, base));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    vi.restoreAllMocks();
  });

  const call = (path: string, init?: RequestInit) => fetch(base + path, init).then(async (r) => ({ status: r.status, text: await r.text() }));

  it("answers state, log and failed actions without the mnemonic or a private key", async () => {
    const bodies: string[] = [];
    for (const action of ["setup", "fund", "lock", "voucher", "deposit", "nope"]) {
      const r = await call("/api/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, params: { role: "owner", ada: "1", amount: "1", tabId: "x" } }),
      });
      expect(r.status).toBe(202);
      bodies.push(r.text);
    }
    await new Promise((r) => setTimeout(r, 300));
    bodies.push((await call("/api/log")).text, (await call("/api/state")).text, (await call("/")).text);
    const state = JSON.parse(bodies.at(-2)!);
    expect(state.roles).toHaveLength(5); // the addresses are shown
    expect(JSON.parse(bodies.at(-3)!).every((e: { status: string }) => e.status === "failed")).toBe(true);

    const everything = [...bodies, ...logged].join("\n");
    // No run of three mnemonic words in a row, no xprv, no 64-hex seed.
    for (let i = 0; i + 3 <= words.length; i++) expect(everything).not.toContain(words.slice(i, i + 3).join(" "));
    expect(everything).not.toMatch(SECRET_KEY);
    // Nor the agent's voucher key (derived from the mnemonic).
    const agentSeed = createHmac("sha256", words.join(" ")).update("cauce-bench/agent-voucher-key").digest("hex");
    expect(everything).not.toContain(agentSeed);
  });

  it("refuses actions from another origin", async () => {
    const r = await call("/api/action", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ action: "fund", params: {} }),
    });
    expect(r.status).toBe(403);
  });

  it("refuses a request whose Host isn't this machine (DNS rebinding)", async () => {
    const port = new URL(base).port;
    const r = await new Promise<number>((resolve) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/api/state", headers: { host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.end();
    });
    expect(r).toBe(403);
  });

  it("accepts the page opened as localhost", async () => {
    const r = await call("/api/action", {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://localhost:${new URL(base).port}` },
      body: JSON.stringify({ action: "toString", params: {} }),
    });
    expect(r.status).toBe(202);
    expect(JSON.parse(r.text)).toMatchObject({ status: "failed", reason: 'Unknown action "toString"' });
  });

  it("refuses a mandate period too short to ever lock in", async () => {
    const r = await call("/api/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "mandateCreate", params: { perPurchase: "5", perPeriod: "10", periodMinutes: "0.5", fund: "20" } }),
    });
    const { id } = JSON.parse(r.text);
    await new Promise((res) => setTimeout(res, 100));
    const entry = JSON.parse((await call("/api/log")).text).find((e: { id: number }) => e.id === id);
    expect(entry.reason).toMatch(/at least 1 minute/);
  });

  it("refuses a non-JSON post (a plain form from another page)", async () => {
    const r = await call("/api/action", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(r.status).toBe(415);
  });
});

describe("starting up", () => {
  const preprod = (words: string) => benchConfigFrom({ CARDANO_NETWORK: "preprod" }, { MNEMONIC: words });
  const quiet = () => vi.spyOn(console, "log").mockImplementation(() => undefined);

  it("doesn't crash on a bad MNEMONIC, and says so without echoing it", async () => {
    const bench = new Bench(preprod("not a real mnemonic at all"));
    const state = await bench.state();
    const missing = (state.status as { missing: string[] }).missing.join(" ");
    expect(missing).toMatch(/isn't a valid mnemonic/);
    expect(missing).not.toContain("not a real mnemonic");
  });

  it("moves an unreadable saved file aside instead of crashing", async () => {
    const spy = quiet();
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    writeFileSync(join(dir, "preprod.json"), "{ half written");
    const bench = new Bench(preprod((MeshWallet.brew() as string[]).join(" ")), { stateDir: dir });
    const state = await bench.state();
    expect((state.status as { archived: string }).archived).toMatch(/couldn't be read/);
    expect(existsSync(join(dir, "preprod.json"))).toBe(false);
    expect(readdirSync(dir)).toHaveLength(1);
    spy.mockRestore();
  });

  it("moves another wallet's saved instance aside", async () => {
    const spy = quiet();
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    writeFileSync(join(dir, "preprod.json"), JSON.stringify({ owner: "ab".repeat(28), vouchers: {} }));
    const bench = new Bench(preprod((MeshWallet.brew() as string[]).join(" ")), { stateDir: dir });
    const state = await bench.state();
    expect((state.status as { archived: string }).archived).toMatch(/another MNEMONIC/);
    spy.mockRestore();
  });
});

describe("the secret-key check", () => {
  it("catches real secret key encodings", () => {
    for (const secret of ["xprv1qpzry9x8gf2tvdw0s3jn54khce6mua7l", "root_xsk1qpzry9x8gf2tvdw0s3jn54", "ed25519_sk1qpzry9x8gf2tvdw0s3jn54", "ed25519e_sk1qpzry9x8gf2tvdw0s3jn54"]) {
      expect(secret).toMatch(SECRET_KEY);
    }
  });
  it("does not fire on an address that contains the letters xsk", () => {
    expect("addr_test1qav6yv295q7g00dyrmj3p4hs2q5gnx02wfhssetx2xskwnz6u7jw757ctsap8q6m").not.toMatch(SECRET_KEY);
    expect("stake_test1uxskwnz6u7jw757ctsap8q6mqpzry9x8gf2tvdw0s3jn54").not.toMatch(SECRET_KEY);
  });
});
