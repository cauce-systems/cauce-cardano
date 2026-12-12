import { describe, expect, it } from "vitest";
import { addressFromData, bech32Decode, bech32Encode, networkIdOf, scriptHashOf } from "./address";
import { readCauceFeeBps, readTabDatum } from "./datums";
import { addressData, settingsDatumCbor } from "./fakeChain";
import { decodePlutusData, hexToBytes } from "./plutusData";
import { blockfrostReader, koiosReader, readerFor } from "./reader";

// A Tab datum and its UTxO as the devnet's Yaci Store served them after a claim
// made through the gateway (off-chain/src/gateway/devnet-demo.ts).
const DEVNET_TAB =
  "d87a9fd8799fd8799f581c946e09756ebfee721777c3c38d6b228d531b076caaec34be57f89f76ffd8799fd8799fd8799f581cc1ca1d1afcec368f76dc6181ccbb5d3e608c73ffb0ae213da34958caffffffff5820df082139392b00c9404fe71a6920b8150006150f18e0d743d25248da6c193f73d8799fd8799f581cee8e5ad70ee25ee790989275eed2d2b7bf602a52a2b45f3f8c4d57d4ffd87a80ffd8799f5820e3552bb42a53d0e9880c42d328c9380211056eee54b5080baa7769052e00477f00ff1a005b8d8019ea601b000001a2665f90dfff";

describe("reading datums", () => {
  it("reads a Tab datum the devnet produced", () => {
    const tab = readTabDatum(decodePlutusData(DEVNET_TAB), 0)!;
    expect(tab.payee).toBe("addr_test1vrhgukkhpm39aeusnzf8tmkj62mm7cp2223tghel33x404qdgdkfk");
    expect(tab.owner).toMatch(/^addr_test1q/);
    expect(tab.tabId).toEqual({ txHash: "e3552bb42a53d0e9880c42d328c9380211056eee54b5080baa7769052e00477f", index: 0 });
    expect(tab.claimed).toBe(6_000_000n);
    expect(tab.fees).toBe(60_000n);
    expect(tab.expiry).toBe(1797013868767n);
  });

  it("skips what isn't a tab: an Order datum or garbage", () => {
    expect(readTabDatum({ constructor: 0, fields: [] }, 0)).toBeUndefined();
    expect(readTabDatum({ int: 1n }, 0)).toBeUndefined();
    expect(readTabDatum(decodePlutusData("d87a80"), 0)).toBeUndefined();
  });

  it("reads cauce_fee_bps from the Settings datum, and refuses one out of range", () => {
    expect(readCauceFeeBps(decodePlutusData(settingsDatumCbor(100)))).toBe(100);
    expect(() => readCauceFeeBps(decodePlutusData(settingsDatumCbor(10_001)))).toThrow(/range/);
  });

  it("decodes big integers, negative ones, chunked bytes and maps", () => {
    expect(decodePlutusData("c249010000000000000000")).toEqual({ int: 2n ** 64n });
    expect(decodePlutusData("20")).toEqual({ int: -1n });
    expect(decodePlutusData("5f4201024103ff")).toEqual({ bytes: "010203" });
    expect(decodePlutusData("a10102")).toEqual({ map: [[{ int: 1n }, { int: 2n }]] });
    expect(decodePlutusData("d905009f01ff")).toEqual({ constructor: 7, fields: [{ int: 1n }] });
    expect(() => decodePlutusData("0101")).toThrow(/trailing/);
  });
});

describe("addresses", () => {
  it("round-trips every Shelley address type through Plutus data", () => {
    for (const header of ["00", "10", "20", "30", "60", "70", "01", "61"]) {
      const stake = Number.parseInt(header[0]!, 16) <= 3 ? "cd".repeat(28) : "";
      const bytes = hexToBytes(header + "ab".repeat(28) + stake);
      const hrp = header.endsWith("1") ? "addr" : "addr_test";
      const a = bech32Encode(hrp, bytes);
      expect(addressFromData(addressData(a), header.endsWith("1") ? 1 : 0)).toBe(a);
      expect(bech32Decode(a).bytes).toEqual(bytes);
    }
  });

  it("knows a script address's hash and network", () => {
    const a = bech32Encode("addr_test", hexToBytes("70" + "ab".repeat(28)));
    expect(scriptHashOf(a)).toBe("ab".repeat(28));
    expect(networkIdOf(a)).toBe(0);
    expect(scriptHashOf(bech32Encode("addr", hexToBytes("61" + "ab".repeat(28))))).toBeUndefined();
  });

  it("refuses a bad checksum", () => {
    const a = bech32Encode("addr_test", hexToBytes("70" + "ab".repeat(28)));
    expect(() => bech32Decode(a.slice(0, -1) + (a.endsWith("q") ? "p" : "q"))).toThrow(/checksum/);
  });
});

describe("chain readers", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("Blockfrost-compatible: pages UTxOs, skips collateral and reference inputs, and finds the block time", async () => {
    const seen: string[] = [];
    const reader = blockfrostReader("http://bf/api/v1/", "pid", (async (url: string, init?: RequestInit) => {
      seen.push(url);
      expect((init?.headers as Record<string, string>).project_id).toBe("pid");
      if (url.includes("/utxos?page=1")) return json(Array.from({ length: 100 }, (_, i) => ({ tx_hash: "aa", output_index: i, address: "x", amount: [{ unit: "lovelace", quantity: "1" }] })));
      if (url.includes("/utxos?page=2")) return json([{ tx_hash: "bb", output_index: 0, address: "x", amount: [{ unit: "lovelace", quantity: "5" }, { unit: "pp01", quantity: "1" }], inline_datum: "d87980" }]);
      if (url.endsWith("/txs/h1")) return json({ block_height: 7 });
      if (url.endsWith("/blocks/7")) return json({ time: 1_700_000_000 });
      if (url.endsWith("/txs/h1/utxos"))
        return json({
          inputs: [
            { tx_hash: "i0", output_index: 0, address: "a", amount: [] },
            { tx_hash: "i1", output_index: 0, address: "a", amount: [], collateral: true },
            { tx_hash: "i2", output_index: 0, address: "a", amount: [], reference: true },
          ],
          outputs: [{ tx_hash: "h1", output_index: 0, address: "b", amount: [{ unit: "lovelace", quantity: "9" }] }],
        });
      return json({}, 404);
    }) as typeof fetch);
    const utxos = await reader.utxosAt("x");
    expect(utxos).toHaveLength(101);
    expect(utxos[100]).toEqual({ txHash: "bb", index: 0, address: "x", lovelace: 5n, assets: { pp01: 1n }, datum: { constructor: 0, fields: [] } });
    const tx = await reader.tx("h1");
    expect(tx.time).toBe(1_700_000_000_000);
    expect(tx.inputs.map((i) => i.txHash)).toEqual(["i0"]);
    expect(seen[0]).toBe("http://bf/api/v1/addresses/x/utxos?page=1&count=100");
  });

  it("Blockfrost-compatible: an address with nothing on it has no UTxOs", async () => {
    const reader = blockfrostReader("http://bf", undefined, (async () => json({ status_code: 404 }, 404)) as typeof fetch);
    expect(await reader.utxosAt("x")).toEqual([]);
  });

  it("Koios: reads UTxOs with their assets and datums, and a transaction's inputs", async () => {
    const reader = koiosReader("https://koios/api/v1", (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (url.includes("/address_utxos")) {
        expect(url).toContain("/address_utxos?offset=0&limit=1000");
        expect(body).toEqual({ _addresses: ["x"], _extended: true });
        return json([{ tx_hash: "aa", tx_index: 1, address: "x", value: "7", asset_list: [{ policy_id: "pp", asset_name: "01", quantity: "1" }], inline_datum: { bytes: "d87980", value: {} } }]);
      }
      expect(body).toEqual({ _tx_hashes: ["h"], _inputs: true, _scripts: true, _assets: true });
      // As preprod's Koios answers: tx_index a string, inputs' datums as JSON only.
      const datum = { bytes: null, value: { constructor: 1, fields: [{ int: 5 }, { bytes: "ab" }, { list: [] }, { map: [{ k: { int: 1 }, v: { int: 2 } }] }] } };
      return json([{ tx_timestamp: 1_700_000_000, inputs: [{ tx_hash: "i0", tx_index: "0", payment_addr: { bech32: "a" }, value: "3", inline_datum: datum }], outputs: [] }]);
    }) as typeof fetch);
    expect(await reader.utxosAt("x")).toEqual([{ txHash: "aa", index: 1, address: "x", lovelace: 7n, assets: { pp01: 1n }, datum: { constructor: 0, fields: [] } }]);
    const tx = await reader.tx("h");
    expect(tx).toMatchObject({ time: 1_700_000_000_000, inputs: [{ txHash: "i0", index: 0, address: "a", lovelace: 3n }] });
    expect(tx.inputs[0]!.datum).toEqual({ constructor: 1, fields: [{ int: 5n }, { bytes: "ab" }, { list: [] }, { map: [[{ int: 1n }, { int: 2n }]] }] });
  });

  it("Koios in a browser goes through the dev server's relay (Koios sends no CORS headers)", async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      return json([]);
    }) as typeof fetch;
    const koios = { kind: "koios", url: "https://preprod.koios.rest/api/v1" } as const;
    await readerFor(koios, f, "http://localhost:5173/koios/preprod/api/v1").utxosAt("x");
    expect(urls[0]).toMatch(/^http:\/\/localhost:5173\/koios\/preprod\/api\/v1\/address_utxos\?/);
    // Outside a browser (no relay), Koios itself.
    await readerFor(koios, f).utxosAt("x");
    expect(urls[1]).toMatch(/^https:\/\/preprod\.koios\.rest\/api\/v1\/address_utxos\?/);
    // The relay is only for Koios.
    await readerFor({ kind: "devnet", url: "http://yaci/api/v1" }, (async (url: string) => (urls.push(url), json([]))) as typeof fetch, "http://relay").utxosAt("x");
    expect(urls[2]).toMatch(/^http:\/\/yaci\/api\/v1\//);
  });
});
