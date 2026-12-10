import { useCallback, useEffect, useRef, useState } from "react";
import type { Cip30Api } from "../../wallet/cip30";
import type { PoolAdapter, PoolState } from "../../pool";

// The pool's state and this wallet's shares, read through the adapter.
// `address` is a dependency too: switching account inside the wallet keeps
// the same API object but changes whose shares to read.
export function usePool(adapter: PoolAdapter, wallet: Cip30Api | undefined, address: string | undefined) {
  const [pool, setPool] = useState<PoolState>();
  const [shares, setShares] = useState<bigint>();
  const [error, setError] = useState<string>();
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    try {
      const [p, s] = await Promise.all([adapter.getPool(), wallet ? adapter.getShares(wallet) : Promise.resolve(undefined)]);
      if (id !== latest.current) return;
      setPool(p);
      setShares(s);
      setError(undefined);
    } catch {
      if (id !== latest.current) return;
      setError("The pool couldn't be read. Check your connection and try again.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- address re-runs the read
  }, [adapter, wallet, address]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { pool, shares, error, refresh };
}
