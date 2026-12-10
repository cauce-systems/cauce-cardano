import { useState } from "react";
import { Button, EmptyState, Modal, Notice, WalletIcon } from "../ui";
import { shortAddress, type InstalledWallet } from "./cip30";
import { useWallet } from "./WalletProvider";

// The wallet button for a page's header: "Connect wallet" opens the picker;
// once connected it shows the address and a Disconnect.
export function WalletControl() {
  const { state, disconnect } = useWallet();
  const [open, setOpen] = useState(false);

  if (state.status === "connected") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="inline-flex min-h-9 items-center gap-2 rounded-md bg-surface px-3 text-small font-semibold tabular-nums shadow-border"
          title={state.address}
        >
          <img src={state.wallet.icon} alt="" className="size-4 rounded-sm" />
          {shortAddress(state.address)}
        </span>
        <Button variant="ghost" size="sm" onClick={disconnect}>
          Disconnect
        </Button>
      </div>
    );
  }

  return (
    <>
      <Button size="sm" variant="secondary" loading={state.status === "connecting"} onClick={() => setOpen(true)}>
        <WalletIcon size={16} />
        Connect wallet
      </Button>
      <WalletPicker open={open} onOpenChange={setOpen} />
    </>
  );
}

export function WalletPicker({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { state, wallets, network, connect } = useWallet();
  const real = wallets.filter((w) => w.key !== "cauce-sample");
  const sample = wallets.find((w) => w.key === "cauce-sample");

  // Stays open on failure, so the error shows where the person is looking.
  const pick = async (wallet: InstalledWallet) => {
    if (await connect(wallet)) onOpenChange(false);
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Connect a wallet" description={`Any CIP-30 wallet set to ${network}.`}>
      <div className="grid gap-3">
        {state.status === "disconnected" && state.error && (
          <Notice tone="error" title="Couldn't connect">
            {state.error}
          </Notice>
        )}
        {real.length === 0 ? (
          <EmptyState icon={<WalletIcon />} title="No Cardano wallet found">
            Install a browser wallet such as Lace or Eternl, switch it to {network}, and reload this page.
          </EmptyState>
        ) : (
          <ul className="m-0 grid list-none gap-2 p-0">
            {real.map((w) => (
              <li key={w.key}>
                <WalletRow wallet={w} onPick={pick} />
              </li>
            ))}
          </ul>
        )}
        {sample && (
          <div className="grid gap-2">
            <p className="m-0 text-small text-ink-mid">Or try the screen with a pretend wallet. It can't move real funds.</p>
            <WalletRow wallet={sample} onPick={pick} />
          </div>
        )}
      </div>
    </Modal>
  );
}

function WalletRow({ wallet, onPick }: { wallet: InstalledWallet; onPick: (w: InstalledWallet) => void }) {
  const { state } = useWallet();
  const connecting = state.status === "connecting";
  return (
    <Button
      variant="outline"
      className="w-full justify-start"
      disabled={connecting}
      loading={connecting && state.wallet.key === wallet.key}
      onClick={() => onPick(wallet)}
    >
      <img src={wallet.icon} alt="" className="size-6 rounded-sm" />
      {wallet.name}
    </Button>
  );
}
