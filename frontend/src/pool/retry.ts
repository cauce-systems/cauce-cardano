import { PoolBusyError } from "./errors";

// A deposit or redemption that loses the race for the pool UTxO retries once
// on its own, with fresh pool state, then gives up (DESIGN.md › Chain
// transactions). The caller shows a Notice with Retry for the second failure.
export async function withContentionRetry<T>(op: () => Promise<T>, refresh: () => Promise<unknown>): Promise<T> {
  try {
    return await op();
  } catch (e) {
    if (!(e instanceof PoolBusyError)) throw e;
    await refresh();
    return op();
  }
}
