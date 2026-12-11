import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderDetail, ProvidersAdapter, ProvidersReport } from "../../providers";

// The list of providers, read through the adapter.
export function useProviders(adapter: ProvidersAdapter) {
  const [report, setReport] = useState<ProvidersReport>();
  const [error, setError] = useState<string>();
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++latest.current;
    setError(undefined);
    try {
      const r = await adapter.listProviders();
      if (id === latest.current) setReport(r);
    } catch {
      if (id === latest.current) setError("The API providers couldn't be read. Check your connection and try again.");
    }
  }, [adapter]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { report, error, refresh };
}

// One provider's detail. Shows nothing (a skeleton) while another provider's
// detail loads, and drops answers and errors for a provider no longer selected.
export function useProviderDetail(adapter: ProvidersAdapter, id: string | undefined) {
  const [detail, setDetail] = useState<ProviderDetail>();
  const [error, setError] = useState<{ id: string; message: string }>();
  const latest = useRef(0);

  const load = useCallback(async () => {
    const req = ++latest.current;
    setError(undefined);
    if (!id) return setDetail(undefined);
    try {
      const d = await adapter.getProvider(id);
      if (req === latest.current) setDetail(d);
    } catch (e) {
      if (req !== latest.current) return;
      setDetail(undefined);
      setError({
        id,
        message: e instanceof Error && e.name === "ProviderNotFoundError" ? e.message : "This provider couldn't be read. Try again.",
      });
    }
  }, [adapter, id]);

  useEffect(() => {
    load();
  }, [load]);

  return {
    detail: detail?.id === id ? detail : undefined,
    error: error && error.id === id ? error.message : undefined,
    retry: load,
  };
}
