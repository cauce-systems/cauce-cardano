// The settlement and Settings datums the providers screen reads, mirroring
// on-chain/lib/cauce/types.ak (SettlementDatum.Tab, SettingsDatum, CauceSettings).
import { addressFromData } from "./address";
import { bytesOf, constrOf, intOf, isConstr, type PlutusData } from "./plutusData";

export interface TabDatum {
  owner: string;
  agentVkey: string;
  payee: string;
  tabId: { txHash: string; index: number };
  claimed: bigint;
  fees: bigint;
  expiry: bigint;
}

// spec/settlement.md › Prepaid tab: `tab_reserve`, what a tab always keeps.
export const TAB_RESERVE = 3_000_000n;

// The `Tab` datum (constructor 1), or undefined for an Order (constructor 0)
// or anything else at the address.
export function readTabDatum(d: PlutusData, networkId: 0 | 1): TabDatum | undefined {
  if (!isConstr(d) || d.constructor !== 1) return undefined;
  try {
    const [owner, vkey, payee, tabId, claimed, fees, expiry] = constrOf(d, 1, 7, "Tab datum");
    const [txHash, index] = constrOf(tabId, 0, 2, "tab_id");
    return {
      owner: addressFromData(owner!, networkId),
      agentVkey: bytesOf(vkey, "agent_vkey"),
      payee: addressFromData(payee!, networkId),
      tabId: { txHash: bytesOf(txHash, "tab_id.transaction_id"), index: Number(intOf(index, "tab_id.output_index")) },
      claimed: intOf(claimed, "claimed"),
      fees: intOf(fees, "fees"),
      expiry: intOf(expiry, "expiry"),
    };
  } catch {
    return undefined; // a malformed tab: the validator pays it back to its owner; nothing to show here
  }
}

// `cauce_fee_bps` from `SettingsDatum.current` (the value in force today).
export function readCauceFeeBps(d: PlutusData): number {
  const [current] = constrOf(d, 0, 3, "SettingsDatum");
  const [, cauce] = constrOf(current, 0, 4, "CauceSettings");
  const bps = intOf(cauce, "cauce_fee_bps");
  if (bps < 0n || bps > 10_000n) throw new Error("Settings: cauce_fee_bps out of range");
  return Number(bps);
}

// The Settings NFT's asset name ("settings"), as in off-chain/src/settings.ts.
export const SETTINGS_TOKEN_NAME_HEX = "73657474696e6773";
