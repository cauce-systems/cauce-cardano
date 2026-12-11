// Shelley addresses: from a Plutus `Address` to bech32, and back to the bytes'
// payment credential, so tab datums can be compared with the gateway's payees.
// CIP-19 (header types 0-3, 6, 7) and BIP-173 bech32 (no length limit:
// addresses run past 90 characters).
import { bytesOf, constrOf, hexToBytes, isConstr, type PlutusData } from "./plutusData";

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk;
}

const hrpExpand = (hrp: string) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];

function convertBits(data: Uint8Array | number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const max = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & max);
  else if (!pad && (bits >= from || ((acc << (to - bits)) & max) !== 0)) throw new Error("bech32: bad padding");
  return out;
}

export function bech32Encode(hrp: string, bytes: Uint8Array): string {
  const data = convertBits(bytes, 8, 5, true);
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join("")}`;
}

export function bech32Decode(s: string): { hrp: string; bytes: Uint8Array } {
  const lower = s.toLowerCase();
  const sep = lower.lastIndexOf("1");
  if (sep < 1 || lower !== s && s.toUpperCase() !== s) throw new Error("bech32: malformed");
  const hrp = lower.slice(0, sep);
  const data = [...lower.slice(sep + 1)].map((c) => {
    const i = CHARSET.indexOf(c);
    if (i < 0) throw new Error("bech32: bad character");
    return i;
  });
  if (data.length < 6 || polymod([...hrpExpand(hrp), ...data]) !== 1) throw new Error("bech32: bad checksum");
  return { hrp, bytes: Uint8Array.from(convertBits(data.slice(0, -6), 5, 8, false)) };
}

type Credential = { key: boolean; hash: string };

function credential(d: PlutusData | undefined, what: string): Credential {
  if (isConstr(d) && d.constructor === 1) return { key: false, hash: bytesOf(constrOf(d, 1, 1, what)[0], what) };
  return { key: true, hash: bytesOf(constrOf(d, 0, 1, what)[0], what) };
}

// A Plutus `Address { payment_credential, stake_credential: Option<Referenced<Credential>> }`
// as bech32. Pointer stake credentials have no place on the screen and throw.
export function addressFromData(d: PlutusData, networkId: 0 | 1): string {
  const [pay, stakeOpt] = constrOf(d, 0, 2, "Address");
  const payment = credential(pay, "payment credential");
  let stake: Credential | undefined;
  if (isConstr(stakeOpt) && stakeOpt.constructor === 0) {
    const [referenced] = constrOf(stakeOpt, 0, 1, "stake credential");
    const [inline] = constrOf(referenced, 0, 1, "inline stake credential (pointers aren't supported)");
    stake = credential(inline, "stake credential");
  } else constrOf(stakeOpt, 1, 0, "stake credential");
  for (const c of [payment, stake]) if (c && c.hash.length !== 56) throw new Error("Address: credentials are 28 bytes");

  const type = stake ? (payment.key ? 0 : 1) | (stake.key ? 0 : 2) : payment.key ? 6 : 7;
  const bytes = hexToBytes(
    ((type << 4) | networkId).toString(16).padStart(2, "0") + payment.hash + (stake?.hash ?? ""),
  );
  return bech32Encode(networkId === 1 ? "addr" : "addr_test", bytes);
}

// The network a bech32 Shelley address is for: 0 testnets, 1 mainnet.
export function networkIdOf(address: string): 0 | 1 {
  const { bytes } = bech32Decode(address);
  return (bytes[0]! & 0x0f) === 1 ? 1 : 0;
}

// The script hash an address pays to, or undefined for a key address.
export function scriptHashOf(address: string): string | undefined {
  const { bytes } = bech32Decode(address);
  if (!((bytes[0]! >> 4) & 1)) return undefined;
  return Array.from(bytes.slice(1, 29), (x) => x.toString(16).padStart(2, "0")).join("");
}
