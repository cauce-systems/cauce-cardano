// The agent's side of a tab: what to send with each call. The agent signs a
// cumulative voucher with its key and puts it in two headers.

import type { TabDatum } from "../settlement.js";
import { signVoucher } from "../voucher-sign.js";

/** `X-Cauce-Tab` and `X-Cauce-Voucher` for a call, signing `amount` (cumulative lovelace) for this tab. */
export function voucherHeaders(p: {
  settlementHash: string;
  tab: Pick<TabDatum, "payee" | "tabId">;
  amount: bigint;
  /** The agent's 32-byte ed25519 seed, hex. */
  agentSeed: string;
}): Record<string, string> {
  const signature = signVoucher({ scriptHash: p.settlementHash, payee: p.tab.payee, tabId: p.tab.tabId, amount: p.amount }, p.agentSeed);
  return {
    "x-cauce-tab": `${p.tab.tabId.txHash}#${p.tab.tabId.outputIndex}`,
    "x-cauce-voucher": `${p.amount}:${signature}`,
  };
}
