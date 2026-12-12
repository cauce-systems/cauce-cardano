import { useEffect, useRef, useState } from "react";
import {
  formatAda,
  formatShares,
  poolAdapter,
  poolValue,
  positionOf,
  shareValueLovelace,
  type PoolAdapter,
  type PoolState,
  type Submitted,
} from "../../pool";
import {
  Badge,
  Button,
  Card,
  DepositIcon,
  EmptyState,
  Metric,
  MetricGroup,
  Notice,
  Page,
  RedeemIcon,
  Skeleton,
  SkeletonRegion,
  Spinner,
  useToast,
  WalletIcon,
} from "../../ui";
import { shortAddress } from "../../wallet/cip30";
import { WalletControl, WalletPicker } from "../../wallet/WalletControl";
import { useWallet } from "../../wallet/WalletProvider";
import { DepositModal } from "./DepositModal";
import { RedeemFlow } from "./RedeemFlow";
import { pendingStore, usePending, type Pending } from "./pendingStore";
import { usePool } from "./usePool";

export function PoolPage({ adapter = poolAdapter }: { adapter?: PoolAdapter }) {
  const { state: wallet, network } = useWallet();
  const api = wallet.status === "connected" && wallet.networkOk ? wallet.api : undefined;
  const address = api && wallet.status === "connected" ? wallet.address : undefined;
  const { pool, shares, error, refresh } = usePool(adapter, api, address);
  const toast = useToast();
  const [modal, setModal] = useState<"deposit" | "redeem" | "connect">();
  const pending = usePending(address);
  const [lost, setLost] = useState<Pending & { address: string }>();

  // When this wallet's pending transaction settles, read the numbers again.
  // Here, not only in track(): the page may have been left and remounted.
  const wasPending = useRef(pending?.txHash);
  useEffect(() => {
    if (wasPending.current && !pending) refresh();
    wasPending.current = pending?.txHash;
  }, [pending, refresh]);

  // building → submitted (toast + pending notice) → confirmed (numbers update).
  const track = (kind: Pending["kind"], tx: Submitted, summary: string) => {
    if (!address) return;
    const owner = address;
    const p = { kind, txHash: tx.txHash, summary };
    const url = adapter.explorerUrl(tx.txHash);
    pendingStore.set(owner, p);
    setLost(undefined);
    toast.show({
      title: `${kind === "deposit" ? "Deposit" : "Redemption"} submitted · ${summary}`,
      description: `Tx ${shortAddress(tx.txHash)}`,
      tone: "success",
      action: url ? { label: "View", onClick: () => window.open(url, "_blank", "noopener") } : undefined,
    });
    adapter.awaitConfirmation(tx.txHash).then(
      () => {
        pendingStore.clear(owner, p.txHash);
        toast.show({ title: `${kind === "deposit" ? "Deposit" : "Redemption"} confirmed · ${summary}`, tone: "success" });
      },
      () => {
        pendingStore.clear(owner, p.txHash);
        setLost({ ...p, address: owner });
      },
    );
  };

  const sample = pool?.source === "sample";

  return (
    <Page
      title="Pool"
      description="Deposit ADA, watch your shares grow with fees, and redeem."
      actions={<WalletControl />}
    >
      {sample && (
        <Notice tone="info" title="Sample data">
          The pool contract isn't on {network} yet. Every number and transaction on this screen is simulated, and
          nothing leaves your wallet.
        </Notice>
      )}

      {error && (
        <Notice
          tone="error"
          title="Couldn't read the pool"
          action={
            <Button variant="link" onClick={refresh}>
              Retry
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      {pool ? <PoolMetrics pool={pool} /> : !error && <MetricsSkeleton />}

      <Card title="Your position" actions={sample && <Badge tone="info">Sample data</Badge>}>
        {wallet.status !== "connected" ? (
          <div className="grid gap-4">
            <EmptyState icon={<WalletIcon />} title="Connect a wallet to deposit">
              Your shares and what they're worth show here.
            </EmptyState>
            <Button
              className="justify-self-center"
              loading={wallet.status === "connecting"}
              onClick={() => setModal("connect")}
            >
              <WalletIcon size={18} />
              Connect wallet
            </Button>
          </div>
        ) : !wallet.networkOk ? (
          <Notice tone="warning" title="Wrong network">
            {wallet.wallet.name} is on {wallet.networkId === 1 ? "mainnet" : "a test network"}. Switch it to {network} and
            come back to this page.
          </Notice>
        ) : !pool || shares === undefined ? (
          <SkeletonRegion label="Loading your position" className="grid gap-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-8 w-56" />
          </SkeletonRegion>
        ) : (
          <Position
            pool={pool}
            shares={shares}
            pending={pending}
            lost={lost?.address === address ? lost : undefined}
            onDeposit={() => setModal("deposit")}
            onRedeem={() => setModal("redeem")}
          />
        )}
      </Card>

      <WalletPicker open={modal === "connect"} onOpenChange={(o) => setModal(o ? "connect" : undefined)} />
      {api && pool && (
        <>
          <DepositModal
            open={modal === "deposit"}
            onOpenChange={(o) => setModal(o ? "deposit" : undefined)}
            adapter={adapter}
            wallet={api}
            pool={pool}
            network={network}
            refresh={refresh}
            onSubmitted={(tx, lovelace) => track("deposit", tx, formatAda(lovelace, 6))}
          />
          <RedeemFlow
            open={modal === "redeem"}
            onOpenChange={(o) => setModal(o ? "redeem" : undefined)}
            adapter={adapter}
            wallet={api}
            pool={pool}
            held={shares ?? 0n}
            network={network}
            refresh={refresh}
            onSubmitted={(tx, m) => track("redeem", tx, formatShares(m, 6))}
          />
        </>
      )}
    </Page>
  );
}

function PoolMetrics({ pool }: { pool: PoolState }) {
  const cap = pool.outsideCapLovelace;
  const used = cap > 0n ? Number((pool.outsideLovelace * 100n) / cap) : 0;
  return (
    <MetricGroup title="Pool" columns={4}>
      <Metric
        label="Share value"
        value={formatAda(shareValueLovelace(pool), 6)}
        detail={pool.feesEarnedLovelace !== undefined ? `per share · ${formatAda(pool.feesEarnedLovelace)} fees earned` : "per share"}
        compact
      />
      <Metric
        label="Pool value"
        value={formatAda(poolValue(pool), 0)}
        detail={pool.cauceOwedLovelace > 0n ? "On Cardano plus outside, less Cauce's fees" : "On Cardano plus outside"}
        compact
      />
      <Metric
        label="On Cardano"
        value={formatAda(pool.cardanoLovelace, 0)}
        detail={
          pool.cauceOwedLovelace > 0n
            ? `Pays redemptions · ${formatAda(pool.cauceOwedLovelace)} of it is Cauce's fees`
            : "Pays redemptions"
        }
        compact
      />
      <Metric
        label="Outside Cardano"
        value={formatAda(pool.outsideLovelace, 0)}
        detail={`${used}% of the ${formatAda(cap, 0)} cap, on Base`}
        compact
      />
    </MetricGroup>
  );
}

function MetricsSkeleton() {
  return (
    <SkeletonRegion label="Loading the pool" className="grid grid-cols-2 gap-3 wide:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="grid gap-2 glass rounded-2xl p-4">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-28" />
        </div>
      ))}
    </SkeletonRegion>
  );
}

function Position({
  pool,
  shares,
  pending,
  lost,
  onDeposit,
  onRedeem,
}: {
  pool: PoolState;
  shares: bigint;
  pending?: Pending;
  lost?: Pending;
  onDeposit: () => void;
  onRedeem: () => void;
}) {
  const pos = positionOf(pool, shares);
  const capped = pos.redeemableNowLovelace < pos.valueLovelace;
  return (
    <div className="grid gap-5">
      <dl className="m-0 grid grid-cols-2 gap-4 wide:grid-cols-3">
        <div>
          <dt className="text-small text-ink-mid">Your shares</dt>
          <dd className="m-0 mt-1 font-semibold tracking-[-0.02em] text-h1 leading-tight tabular-nums">{formatShares(pos.shares)}</dd>
        </div>
        <div>
          <dt className="text-small text-ink-mid">Worth</dt>
          <dd className="m-0 mt-1 font-semibold tracking-[-0.02em] text-h1 leading-tight tabular-nums">{formatAda(pos.valueLovelace)}</dd>
        </div>
        <div className="col-span-2 wide:col-span-1">
          <dt className="text-small text-ink-mid">Redeemable now</dt>
          <dd className="m-0 mt-1 font-semibold tracking-[-0.02em] text-h1 leading-tight tabular-nums">
            {formatAda(pos.redeemableNowLovelace)}
          </dd>
          {capped && (
            <p className="m-0 mt-1 text-small text-ink-mid">
              The rest is outside Cardano until the relayer brings it back.
            </p>
          )}
        </div>
      </dl>

      {pending && (
        <Notice tone="info" title={`${pending.kind === "deposit" ? "Deposit" : "Redemption"} pending · ${pending.summary}`}>
          <span className="inline-flex items-center gap-2">
            <Spinner />
            Waiting for the network to confirm tx {shortAddress(pending.txHash)}. The numbers update when it does.
          </span>
        </Notice>
      )}
      {lost && (
        <Notice tone="error" title={`${lost.kind === "deposit" ? "Deposit" : "Redemption"} didn't confirm`}>
          Tx {shortAddress(lost.txHash)} never made it on chain, so nothing moved. Try again.
        </Notice>
      )}

      <div className="flex flex-wrap gap-2">
        <Button onClick={onDeposit} disabled={!!pending}>
          <DepositIcon />
          Deposit
        </Button>
        <Button variant="outline" onClick={onRedeem} disabled={!!pending || shares <= 0n}>
          <RedeemIcon />
          Redeem
        </Button>
      </div>
    </div>
  );
}
