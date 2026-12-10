import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Network } from "../config";
import {
  displayAddress,
  expectedNetworkId,
  listWallets,
  walletErrorMessage,
  type Cip30Api,
  type InstalledWallet,
} from "./cip30";
import { SAMPLE_WALLET } from "./sampleWallet";

// The connected CIP-30 wallet, for the whole app. One wallet at a time.
//
// CIP-30 has no "disconnect": Disconnect forgets the wallet here and stops
// reconnecting it on load. Revoking the site's access is done in the wallet.

export type WalletState =
  | { status: "disconnected"; error?: string }
  | { status: "connecting"; wallet: InstalledWallet }
  | {
      status: "connected";
      wallet: InstalledWallet;
      api: Cip30Api;
      // bech32, for people
      address: string;
      networkId: number;
      // false: the wallet is on the wrong network; don't let it transact.
      networkOk: boolean;
    };

interface WalletContext {
  state: WalletState;
  wallets: InstalledWallet[];
  network: Network;
  // Resolves true once connected; on failure the state carries the error.
  connect: (wallet: InstalledWallet) => Promise<boolean>;
  disconnect: () => void;
  // Read the network and address again (the person may have switched them).
  recheck: () => Promise<void>;
}

const Context = createContext<WalletContext | null>(null);
const REMEMBER = "cauce.wallet";

function remembered(): string | null {
  try {
    return localStorage.getItem(REMEMBER);
  } catch {
    return null;
  }
}

function remember(key: string | null) {
  try {
    if (key) localStorage.setItem(REMEMBER, key);
    else localStorage.removeItem(REMEMBER);
  } catch {
    // private mode: reconnecting on load just won't happen
  }
}

function injected(): Record<string, unknown> | undefined {
  return (window as unknown as { cardano?: Record<string, unknown> }).cardano;
}

export function WalletProvider({
  network,
  allowSample,
  children,
}: {
  network: Network;
  // Offer the pretend wallet (only while the pool is sample data).
  allowSample: boolean;
  children: ReactNode;
}) {
  const [state, setState] = useState<WalletState>({ status: "disconnected" });
  const [installed, setInstalled] = useState<InstalledWallet[]>(() => listWallets(injected()));
  const attempt = useRef(0);

  const wallets = useMemo(() => (allowSample ? [...installed, SAMPLE_WALLET] : installed), [installed, allowSample]);

  // Wallets inject themselves after the page loads, some late.
  useEffect(() => {
    const read = () => setInstalled(listWallets(injected()));
    const timers = [300, 1000, 2500].map((ms) => setTimeout(read, ms));
    return () => timers.forEach(clearTimeout);
  }, []);

  const read = useCallback(
    async (wallet: InstalledWallet, api: Cip30Api): Promise<WalletState> => {
      const [networkId, change] = await Promise.all([api.getNetworkId(), api.getChangeAddress()]);
      return {
        status: "connected",
        wallet,
        api,
        address: displayAddress(change),
        networkId,
        networkOk: networkId === expectedNetworkId(network),
      };
    },
    [network],
  );

  const connect = useCallback(
    async (wallet: InstalledWallet) => {
      const id = ++attempt.current;
      setState({ status: "connecting", wallet });
      try {
        const api = await wallet.enable();
        const next = await read(wallet, api);
        if (id !== attempt.current) return false;
        setState(next);
        remember(wallet.key);
        return true;
      } catch (e) {
        if (id !== attempt.current) return false;
        setState({
          status: "disconnected",
          error: walletErrorMessage(e, `${wallet.name} didn't connect. Open it, unlock it and try again.`),
        });
        return false;
      }
    },
    [read],
  );

  const disconnect = useCallback(() => {
    attempt.current++;
    remember(null);
    setState({ status: "disconnected" });
  }, []);

  const recheck = useCallback(async () => {
    if (state.status !== "connected") return;
    try {
      const next = await read(state.wallet, state.api);
      setState((s) => (s.status === "connected" && s.api === state.api ? next : s));
    } catch {
      // The wallet locked or revoked access: treat it as disconnected.
      const error = `${state.wallet.name} stopped answering. Connect it again.`;
      setState((s) => (s.status === "connected" && s.api === state.api ? { status: "disconnected", error } : s));
    }
  }, [state, read]);

  // Reconnect the remembered wallet, without a prompt if it is still enabled.
  useEffect(() => {
    if (state.status !== "disconnected") return;
    const key = remembered();
    const wallet = key && wallets.find((w) => w.key === key);
    if (!wallet) return;
    let cancelled = false;
    wallet.isEnabled().then(
      (enabled) => !cancelled && enabled && connect(wallet),
      () => {},
    );
    return () => {
      cancelled = true;
    };
    // Only when the list of wallets changes (they inject late).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallets]);

  // Coming back from the wallet's window: it may have switched network or account.
  useEffect(() => {
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [recheck]);

  const value = useMemo(
    () => ({ state, wallets, network, connect, disconnect, recheck }),
    [state, wallets, network, connect, disconnect, recheck],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWallet(): WalletContext {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("useWallet must be used inside a <WalletProvider>.");
  return ctx;
}
