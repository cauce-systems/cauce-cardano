import { useCallback, useEffect, useRef, useState } from "react";
import type { StoresAdapter, StoresReport } from "../../stores";

// The stores, read through the adapter. A late answer to an older read is dropped.
export function useStores(adapter: StoresAdapter) {
  const [report, setReport] = useState<StoresReport>();
  const [error, setError] = useState<string>();
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    setError(undefined);
    try {
      const r = await adapter.getStores();
      if (id === latest.current) setReport(r);
    } catch {
      if (id === latest.current) setError("The stores couldn't be read. Check that the stack is running and try again.");
    }
  }, [adapter]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { report, error, refresh };
}
