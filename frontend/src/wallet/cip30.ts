// CIP-30 (https://cips.cardano.org/cip/CIP-30), by hand. The dashboard only
// needs to list wallets, enable one, read its network and address, and hand
// it to the pool adapter to sign. No Mesh here: @meshsdk/react is still a
// beta (2.0.0-beta.2), and the chain adapter can build with @meshsdk/core
// through the off-chain/ library (D-02) using the same Cip30Api object.

import type { Network } from "../config";

// The subset of the enabled API the dashboard and the adapters use. Values are
// hex CBOR, as CIP-30 defines them.
export interface Cip30Api {
  getNetworkId(): Promise<number>;
  getUsedAddresses(): Promise<string[]>;
  getChangeAddress(): Promise<string>;
  getBalance(): Promise<string>;
  getUtxos(): Promise<string[] | null | undefined>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
}

// What a wallet injects under window.cardano.<key> before it is enabled.
export interface Cip30Provider {
  name: string;
  icon: string;
  apiVersion: string;
  enable(): Promise<Cip30Api>;
  isEnabled(): Promise<boolean>;
}

export interface InstalledWallet extends Cip30Provider {
  key: string;
}

function isProvider(value: unknown): value is Cip30Provider {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.enable === "function" && typeof v.name === "string";
}

// Every injected CIP-30 wallet, in the order they injected themselves.
export function listWallets(injected: Record<string, unknown> | undefined): InstalledWallet[] {
  if (!injected) return [];
  return Object.entries(injected)
    .filter((entry): entry is [string, Cip30Provider] => isProvider(entry[1]))
    .map(([key, p]) => ({
      key,
      name: p.name,
      icon: p.icon,
      apiVersion: p.apiVersion,
      // Called on the provider, so wallets that rely on `this` keep working.
      enable: () => p.enable(),
      isEnabled: () => (typeof p.isEnabled === "function" ? p.isEnabled() : Promise.resolve(false)),
    }));
}

// What getNetworkId() returns on the right network. CIP-30 only tells test
// networks (0) from mainnet (1): it can't tell preprod from preview, so the
// dashboard also says which network it expects.
export function expectedNetworkId(network: Network): 0 | 1 {
  return network === "mainnet" ? 1 : 0;
}

// CIP-30 error shapes: APIError { code, info } and TxSignError { code, info }.
// code -3 / 2 is "the person declined".
export function walletErrorMessage(e: unknown, fallback: string): string {
  if (e && typeof e === "object") {
    const { code, info } = e as { code?: number; info?: string };
    if (code === -3 || code === 2) return "You declined in the wallet.";
    if (typeof info === "string" && info) return info;
  }
  return fallback;
}

// ---- Addresses ----------------------------------------------------------

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

function toWords(bytes: Uint8Array): number[] {
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xfff; // at most 12 bits are pending
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >>> bits) & 31);
    }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  return words;
}

// Bech32 (BIP-173), without the 90-character limit: Cardano addresses are
// longer than that.
export function bech32Encode(hrp: string, bytes: Uint8Array): string {
  const words = toWords(bytes);
  const expanded = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const mod = polymod([...expanded, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map((w) => CHARSET[w]).join("")}`;
}

// CIP-30 returns addresses as hex bytes; people read bech32 (addr_test1…).
// The low nibble of the header byte is the network: 0 testnet, 1 mainnet.
export function displayAddress(hex: string): string {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2) return hex;
  const bytes = Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));
  // Header types 0-7 are Shelley base/pointer/enterprise addresses. Byron
  // (8) and anything else isn't bech32 here: show the hex.
  if (bytes.length === 0 || bytes[0] >> 4 > 7) return hex;
  return bech32Encode((bytes[0] & 0x0f) === 1 ? "addr" : "addr_test", bytes);
}

export function shortAddress(address: string): string {
  return address.length <= 24 ? address : `${address.slice(0, 12)}…${address.slice(-6)}`;
}
