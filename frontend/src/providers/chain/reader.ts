// Reads the few chain facts the providers screen needs, through whichever
// provider ../../config.ts picked: the local devnet's Blockfrost-compatible
// API (Yaci Store), Blockfrost, or Koios. Read-only; no keys beyond the
// Blockfrost project ID the dashboard already uses.
import type { Provider } from "../../config";
import { decodePlutusData, type PlutusData } from "./plutusData";

export interface ChainUtxo {
  txHash: string;
  index: number;
  address: string;
  lovelace: bigint;
  // unit (policy id + asset name, hex) -> quantity
  assets: Record<string, bigint>;
  // The inline datum, decoded; undefined when there is none or it isn't Plutus data.
  datum?: PlutusData;
}

export interface ChainTx {
  hash: string;
  // POSIX ms of its block.
  time: number;
  // Spent inputs only (no collateral or reference inputs).
  inputs: ChainUtxo[];
  outputs: ChainUtxo[];
}

export interface ChainReader {
  utxosAt(address: string): Promise<ChainUtxo[]>;
  tx(hash: string): Promise<ChainTx>;
}

type Fetch = typeof fetch;

function fromCbor(hex: string | null | undefined): PlutusData | undefined {
  if (!hex) return undefined;
  try {
    return decodePlutusData(hex);
  } catch {
    return undefined;
  }
}

// Koios's JSON form of Plutus data (cardano-cli's detailed schema).
type DatumJson = { constructor?: number; fields?: DatumJson[]; int?: number | string; bytes?: string; list?: DatumJson[]; map?: { k: DatumJson; v: DatumJson }[] };

export function fromDetailedJson(j: DatumJson): PlutusData {
  if (j.int !== undefined) return { int: BigInt(j.int) };
  if (j.bytes !== undefined) return { bytes: j.bytes };
  if (j.list !== undefined) return { list: j.list.map(fromDetailedJson) };
  if (j.map !== undefined) return { map: j.map.map(({ k, v }) => [fromDetailedJson(k), fromDetailedJson(v)]) };
  if (j.constructor !== undefined && typeof j.constructor === "number" && j.fields) return { constructor: j.constructor, fields: j.fields.map(fromDetailedJson) };
  throw new Error("Not Plutus data");
}

async function ok<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

// ---------------------------------------------------- Blockfrost-compatible

type BfAmount = { unit: string; quantity: string }[];
type BfUtxo = {
  tx_hash: string;
  output_index: number;
  address: string;
  amount: BfAmount;
  inline_datum?: string | null;
  collateral?: boolean;
  reference?: boolean;
};

function fromAmount(amount: BfAmount): { lovelace: bigint; assets: Record<string, bigint> } {
  let lovelace = 0n;
  const assets: Record<string, bigint> = {};
  for (const a of amount) {
    if (a.unit === "lovelace") lovelace += BigInt(a.quantity);
    else assets[a.unit] = (assets[a.unit] ?? 0n) + BigInt(a.quantity);
  }
  return { lovelace, assets };
}

const bfUtxo = (u: BfUtxo, txHash = u.tx_hash): ChainUtxo => ({
  txHash,
  index: u.output_index,
  address: u.address,
  ...fromAmount(u.amount),
  ...(fromCbor(u.inline_datum) ? { datum: fromCbor(u.inline_datum)! } : {}),
});

export function blockfrostReader(baseUrl: string, projectId?: string, f: Fetch = fetch): ChainReader {
  const base = baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = projectId ? { project_id: projectId } : {};
  const get = <T>(path: string) => f(`${base}${path}`, { headers }).then((r) => (r.status === 404 ? ([] as T) : ok<T>(r, path)));

  return {
    async utxosAt(address) {
      const out: ChainUtxo[] = [];
      for (let page = 1; ; page++) {
        const rows = await get<BfUtxo[]>(`/addresses/${address}/utxos?page=${page}&count=100`);
        out.push(...rows.map((u) => bfUtxo(u)));
        if (rows.length < 100) return out;
      }
    },
    async tx(hash) {
      const [info, utxos] = await Promise.all([
        f(`${base}/txs/${hash}`, { headers }).then((r) => ok<{ block_time?: number; block_height: number }>(r, `/txs/${hash}`)),
        f(`${base}/txs/${hash}/utxos`, { headers }).then((r) => ok<{ inputs: BfUtxo[]; outputs: BfUtxo[] }>(r, `/txs/${hash}/utxos`)),
      ]);
      // Yaci Store leaves block_time out of /txs/{hash}; its block has it.
      const seconds =
        info.block_time ??
        (await f(`${base}/blocks/${info.block_height}`, { headers }).then((r) => ok<{ time: number }>(r, `/blocks/${info.block_height}`))).time;
      return {
        hash,
        time: seconds * 1000,
        inputs: utxos.inputs.filter((u) => !u.collateral && !u.reference).map((u) => bfUtxo(u)),
        outputs: utxos.outputs.filter((u) => !u.collateral).map((u) => bfUtxo(u, hash)),
      };
    },
  };
}

// -------------------------------------------------------------------- Koios

type KoiosAsset = { policy_id: string; asset_name: string | null; quantity: string };
type KoiosUtxo = {
  tx_hash: string;
  tx_index: number | string;
  address?: string;
  payment_addr?: { bech32: string };
  value: string;
  asset_list?: KoiosAsset[] | null;
  // tx_info gives inputs' datums as JSON only (bytes null).
  inline_datum?: { bytes: string | null; value?: DatumJson } | null;
};

function koiosDatum(d: KoiosUtxo["inline_datum"]): PlutusData | undefined {
  if (!d) return undefined;
  if (d.bytes) return fromCbor(d.bytes);
  try {
    return d.value ? fromDetailedJson(d.value) : undefined;
  } catch {
    return undefined;
  }
}

const koiosUtxo = (u: KoiosUtxo): ChainUtxo => {
  const assets: Record<string, bigint> = {};
  for (const a of u.asset_list ?? []) {
    const unit = a.policy_id + (a.asset_name ?? "");
    assets[unit] = (assets[unit] ?? 0n) + BigInt(a.quantity);
  }
  const datum = koiosDatum(u.inline_datum);
  return {
    txHash: u.tx_hash,
    index: Number(u.tx_index),
    address: u.address ?? u.payment_addr?.bech32 ?? "",
    lovelace: BigInt(u.value),
    assets,
    ...(datum ? { datum } : {}),
  };
};

const KOIOS_PAGE = 1000;

export function koiosReader(baseUrl: string, f: Fetch = fetch): ChainReader {
  const base = baseUrl.replace(/\/+$/, "");
  const post = <T>(path: string, body: unknown) =>
    f(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) }).then(
      (r) => ok<T>(r, path),
    );
  return {
    async utxosAt(address) {
      // Koios answers at most 1000 rows; page with offset (PostgREST).
      const out: ChainUtxo[] = [];
      for (let offset = 0; ; offset += KOIOS_PAGE) {
        const rows = await post<KoiosUtxo[]>(`/address_utxos?offset=${offset}&limit=${KOIOS_PAGE}`, { _addresses: [address], _extended: true });
        out.push(...rows.map(koiosUtxo));
        if (rows.length < KOIOS_PAGE) return out;
      }
    },
    async tx(hash) {
      const [info] = await post<{ tx_timestamp: number; inputs: KoiosUtxo[]; outputs: KoiosUtxo[] }[]>("/tx_info", {
        _tx_hashes: [hash],
        _inputs: true,
        _scripts: true, // carries the inline datums
        _assets: true,
      });
      if (!info) throw new Error(`/tx_info: no transaction ${hash}`);
      return { hash, time: info.tx_timestamp * 1000, inputs: info.inputs.map(koiosUtxo), outputs: info.outputs.map(koiosUtxo) };
    },
  };
}

// The reader for the provider config.ts chose. `koiosUrl` replaces Koios's own
// address: in a browser, the dev server's relay (Koios sends no CORS headers).
export function readerFor(provider: Provider, f: Fetch = fetch, koiosUrl?: string): ChainReader {
  switch (provider.kind) {
    case "devnet":
      return blockfrostReader(provider.url, undefined, f);
    case "blockfrost":
      return blockfrostReader(provider.url, provider.projectId, f);
    case "koios":
      return koiosReader(koiosUrl ?? provider.url, f);
  }
}
