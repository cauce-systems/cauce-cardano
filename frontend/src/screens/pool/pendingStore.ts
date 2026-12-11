import { useSyncExternalStore } from "react";

// Transactions submitted from this tab and not yet confirmed, per wallet
// address. Module state, not component state: leaving #/pool and coming back
// must still show the pending transaction and keep its actions disabled.
export type Pending = { kind: "deposit" | "redeem"; txHash: string; summary: string };

const pending = new Map<string, Pending>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const pendingStore = {
  set(address: string, p: Pending) {
    pending.set(address, p);
    emit();
  },
  // Clears only if it is still this transaction.
  clear(address: string, txHash: string) {
    if (pending.get(address)?.txHash !== txHash) return;
    pending.delete(address);
    emit();
  },
};

export function usePending(address: string | undefined): Pending | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (address ? pending.get(address) : undefined),
  );
}
