import { useCallback, useEffect, useRef, useState } from "react";
import { formatAda } from "../../pool/amounts";
import {
  LOVELACE_PER_POINT,
  pointsAdapter,
  shortAddress,
  type LeaderboardEntry,
  type PointsAdapter,
  type PointsReport,
} from "../../points";
import {
  Badge,
  Button,
  Card,
  CopyButton,
  DataTable,
  EmptyState,
  Metric,
  MetricGroup,
  Notice,
  Page,
  PointsIcon,
  RankedBars,
  Skeleton,
  SkeletonRegion,
  type TableColumn,
} from "../../ui";
import { useWallet } from "../../wallet/WalletProvider";

function useLeaderboard(adapter: PointsAdapter) {
  const [report, setReport] = useState<PointsReport>();
  const [error, setError] = useState<string>();
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++latest.current;
    setError(undefined);
    try {
      const r = await adapter.getLeaderboard();
      if (id === latest.current) setReport(r);
    } catch {
      if (id === latest.current) setError("The points couldn't be read from the chain. Check your connection and try again.");
    }
  }, [adapter]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  return { report, error, refresh };
}

export function PointsPage({ adapter = pointsAdapter }: { adapter?: PointsAdapter }) {
  const { network } = useWallet();
  const { report, error, refresh } = useLeaderboard(adapter);
  const sample = report?.source === "sample";
  const columns = leaderboardColumns(report?.pointDiscountLovelace ?? 0n);

  return (
    <Page
      title="Loyalty points"
      description="Buyers earn points on every purchase Cauce settles, minted on-chain in the same transaction, and spend them for a discount on Cauce's fee."
    >
      {sample && (
        <Notice tone="info" title="Sample data">
          The points policy for {network} isn't set (VITE_POINTS_POLICY). Every holder on this screen is simulated.
        </Notice>
      )}

      {error && (
        <Notice
          tone="error"
          title="Couldn't read the points"
          action={
            <Button variant="link" onClick={refresh}>
              Retry
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      {report ? <Totals report={report} /> : !error && <MetricsSkeleton />}

      {report && (
        <div className="grid gap-5 wide:grid-cols-[2fr_1fr]">
          <Card title="Leaderboard" actions={sample && <Badge tone="info">Sample data</Badge>}>
            {report.entries.length === 0 ? (
              <EmptyState icon={<PointsIcon />} title="No points yet">
                A buyer's first points show here once the relayer settles an order of 10 ADA or more.
              </EmptyState>
            ) : (
              <DataTable
                embedded
                label="Points leaderboard"
                columns={columns}
                rows={report.entries}
                rowKey={(e) => e.address}
                minWidth={560}
              />
            )}
          </Card>
          <Card title="How points work">
            <ul className="m-0 grid list-disc gap-2 pl-5 text-small text-ink-mid">
              <li>
                1 point per whole ADA of every order the relayer settles ({formatAda(LOVELACE_PER_POINT * 10n, 0)} or more), minted to
                the buyer by the settlement contract in the release itself. Nobody can mint them any other way.
              </li>
              <li>Put points in a later order and each takes {formatAda(report.pointDiscountLovelace, 3)} off Cauce's fee on that order, up to the whole fee. They are burned on release.</li>
              <li>The pool's fee never changes: points only cost Cauce.</li>
            </ul>
            {report.entries.length > 0 && (
              <div className="mt-5">
                <RankedBars
                  title="Top holders"
                  data={report.entries.slice(0, 5).map((e) => ({ label: shortAddress(e.address), value: Number(e.points) }))}
                  format={(n) => `${n.toLocaleString("en-US")} pts`}
                />
              </div>
            )}
          </Card>
        </div>
      )}
    </Page>
  );
}

function leaderboardColumns(discount: bigint): TableColumn<LeaderboardEntry>[] {
  return [
    { key: "rank", header: "#", num: true, width: 60, render: (e) => e.rank },
    {
      key: "holder",
      header: "Buyer",
      render: (e) => (
        <span className="inline-flex items-center gap-2 font-mono text-small">
          {shortAddress(e.address)}
          <CopyButton value={e.address} label="Copy address" />
        </span>
      ),
    },
    { key: "points", header: "Points", num: true, width: 120, render: (e) => e.points.toLocaleString("en-US") },
    { key: "worth", header: "Up to", num: true, width: 150, render: (e) => formatAda(e.points * discount, 3) },
  ];
}

function Totals({ report }: { report: PointsReport }) {
  return (
    <MetricGroup title="All buyers" columns={3}>
      <Metric label="Buyers with points" value={report.entries.length.toLocaleString("en-US")} detail="Holding at least one point" />
      <Metric label="Points held" value={report.totalPoints.toLocaleString("en-US")} detail="Earned and not spent yet" />
      <Metric
        label="Discount they're worth"
        value={formatAda(report.totalPoints * report.pointDiscountLovelace, 3)}
        detail="At most Cauce's whole fee on each order"
        compact
      />
    </MetricGroup>
  );
}

function MetricsSkeleton() {
  return (
    <SkeletonRegion label="Loading the points" className="grid grid-cols-1 gap-3 wide:grid-cols-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="grid gap-2 rounded-lg bg-surface p-4 shadow-card">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-28" />
        </div>
      ))}
    </SkeletonRegion>
  );
}
