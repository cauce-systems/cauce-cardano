// A pretend CIP-30 wallet for the sample pool, so the screen can be tried end
// to end without a browser extension. It is offered only while the pool is
// sample data (pool/index.ts), and it never signs anything real.
import type { Cip30Api, InstalledWallet } from "./cip30";

// An enterprise address on a test network (header 0x60) with a made-up key hash.
const SAMPLE_ADDRESS = "60" + "ca5ce0".repeat(9) + "ca";

export function sampleWallet(addressHex = SAMPLE_ADDRESS): Cip30Api {
  return {
    getNetworkId: async () => 0,
    getUsedAddresses: async () => [addressHex],
    getChangeAddress: async () => addressHex,
    getBalance: async () => "1a2540be400", // CBOR uint: 10,000 ADA
    getUtxos: async () => [],
    signTx: async () => {
      throw new Error("The sample wallet can't sign real transactions.");
    },
    submitTx: async () => {
      throw new Error("The sample wallet can't submit real transactions.");
    },
  };
}

const ICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#2e6b55"/><path d="M6 9h12v8H6zM8 7h8" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>',
  );

export const SAMPLE_WALLET: InstalledWallet = {
  key: "cauce-sample",
  name: "Sample wallet",
  icon: ICON,
  apiVersion: "0.1.0",
  enable: async () => sampleWallet(),
  isEnabled: async () => true,
};
