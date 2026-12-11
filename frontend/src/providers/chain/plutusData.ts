// Just enough CBOR to read the inline datums the providers screen needs (the
// settlement Tab and Settings datums), without pulling a Cardano SDK into the
// browser bundle. Decodes Plutus data: constructors (tags 121-127, 1280-1400,
// 102), integers (including bignum tags 2 and 3), byte strings (definite and
// chunked), lists and maps. Anything else throws.

export type PlutusData =
  | { constructor: number; fields: PlutusData[] }
  | { int: bigint }
  | { bytes: string }
  | { list: PlutusData[] }
  | { map: [PlutusData, PlutusData][] };

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function hexToBytes(h: string): Uint8Array {
  if (h.length % 2 !== 0 || /[^0-9a-f]/i.test(h)) throw new Error("Not hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

export function decodePlutusData(cborHex: string): PlutusData {
  const buf = hexToBytes(cborHex);
  let pos = 0;

  const byte = () => {
    if (pos >= buf.length) throw new Error("CBOR ended early");
    return buf[pos++]!;
  };

  // The argument of a head byte: a length, a count or an integer.
  function arg(info: number): bigint | null {
    if (info < 24) return BigInt(info);
    if (info === 31) return null; // indefinite
    const n = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
    if (!n) throw new Error(`CBOR: unsupported additional info ${info}`);
    let v = 0n;
    for (let i = 0; i < n; i++) v = (v << 8n) | BigInt(byte());
    return v;
  }

  function bytesItem(info: number): Uint8Array {
    const len = arg(info);
    if (len !== null) {
      const end = pos + Number(len);
      if (end > buf.length) throw new Error("CBOR ended early");
      const out = buf.slice(pos, end);
      pos = end;
      return out;
    }
    const chunks: Uint8Array[] = [];
    for (;;) {
      const h = byte();
      if (h === 0xff) break;
      if (h >> 5 !== 2) throw new Error("CBOR: a chunked byte string holds a non-bytes chunk");
      chunks.push(bytesItem(h & 31));
    }
    const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    let o = 0;
    for (const c of chunks) (out.set(c, o), (o += c.length));
    return out;
  }

  function items(info: number, one: () => void) {
    const n = arg(info);
    if (n === null) {
      while (buf[pos] !== 0xff) one();
      pos++;
    } else for (let i = 0n; i < n; i++) one();
  }

  function item(): PlutusData {
    const h = byte();
    const major = h >> 5;
    const info = h & 31;
    switch (major) {
      case 0:
        return { int: arg(info)! };
      case 1:
        return { int: -1n - arg(info)! };
      case 2:
        return { bytes: hex(bytesItem(info)) };
      case 4: {
        const list: PlutusData[] = [];
        items(info, () => list.push(item()));
        return { list };
      }
      case 5: {
        const map: [PlutusData, PlutusData][] = [];
        items(info, () => map.push([item(), item()]));
        return { map };
      }
      case 6: {
        const tag = Number(arg(info));
        if (tag === 2 || tag === 3) {
          const h2 = byte();
          if (h2 >> 5 !== 2) throw new Error("CBOR: a bignum must hold bytes");
          const v = BigInt("0x" + (hex(bytesItem(h2 & 31)) || "0"));
          return { int: tag === 2 ? v : -1n - v };
        }
        if (tag >= 121 && tag <= 127) return { constructor: tag - 121, fields: listOf(item()) };
        if (tag >= 1280 && tag <= 1400) return { constructor: tag - 1280 + 7, fields: listOf(item()) };
        if (tag === 102) {
          const [c, f] = listOf(item());
          if (!c || !("int" in c) || !f) throw new Error("CBOR: malformed constructor 102");
          return { constructor: Number(c.int), fields: listOf(f) };
        }
        throw new Error(`CBOR: unsupported tag ${tag}`);
      }
      default:
        throw new Error(`CBOR: major type ${major} is not Plutus data`);
    }
  }

  const out = item();
  if (pos !== buf.length) throw new Error("CBOR: trailing bytes after the datum");
  return out;
}

function listOf(d: PlutusData): PlutusData[] {
  if (!("list" in d)) throw new Error("Expected a list");
  return d.list;
}

// `"constructor" in d` is true of every object (Object.prototype), so ask for a number.
export function isConstr(d: PlutusData | undefined): d is { constructor: number; fields: PlutusData[] } {
  return d !== undefined && typeof (d as { constructor?: unknown }).constructor === "number" && Array.isArray((d as { fields?: unknown }).fields);
}

// Readers that throw with what was expected, for malformed datums.
export function constrOf(d: PlutusData | undefined, index: number, arity: number, what: string): PlutusData[] {
  if (!isConstr(d) || d.constructor !== index || d.fields.length !== arity) {
    throw new Error(`${what}: expected constructor ${index} with ${arity} fields`);
  }
  return d.fields;
}

export function intOf(d: PlutusData | undefined, what: string): bigint {
  if (!d || !("int" in d)) throw new Error(`${what}: expected an integer`);
  return d.int;
}

export function bytesOf(d: PlutusData | undefined, what: string): string {
  if (!d || !("bytes" in d)) throw new Error(`${what}: expected bytes`);
  return d.bytes;
}
