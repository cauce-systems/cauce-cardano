import { useEffect, useRef, useState } from "react";
import { formatAda } from "../../pool/amounts";
import {
  formatAgo,
  providersAdapter,
  totals,
  type ProvidersAdapter,
  type ProviderSummary,
} from "../../providers";
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Metric,
  MetricGroup,
  Notice,
  Page,
  ProvidersIcon,
  Skeleton,
  SkeletonRegion,
  sortRows,
  type Sort,
  type TableColumn,
} from "../../ui";
import { useWallet } from "../../wallet/WalletProvider";
import { ProviderDetailCard } from "./ProviderDetailCard";
import { useProviders } from "./useProviders";

export function ProvidersPage({ adapter = providersAdapter }: { adapter?: ProvidersAdapter }) {
  const { network } = useWallet();
  const { report, error, refresh } = useProviders(adapter);
  const [sort, setSort] = useState<Sort>({ key: "earned", dir: "descending" });
  const [selected, setSelected] = useState<string>();
  const detailRef = useRef<HTMLDivElement>(null);
  const chosen = useRef(false);

  // Open the top earner until someone picks one, so the detail is never empty.
  const providers = report?.providers ?? [];
  const current =
    selected ??
    providers.reduce<ProviderSummary | undefined>((top, p) => (!top || p.earnedLovelace > top.earnedLovelace ? p : top), undefined)?.id;

  useEffect(() => {
    if (chosen.current) detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selected]);

  const pick = (id: string) => {
    chosen.current = true;
    setSelected(id);
  };

  const sample = report?.source === "sample";
  const columns = providerColumns(current, pick, report?.asOf ?? 0);

  return (
    <Page title="API providers" description="Paid calls and earnings per provider, settled from prepaid tabs on Cardano.">
      {sample && (
        <Notice tone="info" title="Sample data">
          No API gateway is connected for {network}, so every provider, call and claim on this screen is simulated. Run a
          gateway (it writes GATEWAY_URL to .env) to see real ones.
        </Notice>
      )}

      {error && (
        <Notice
          tone="error"
          title="Couldn't read the API providers"
          action={
            <Button variant="link" onClick={refresh}>
              Retry
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      {report ? <Totals providers={providers} /> : !error && <MetricsSkeleton />}

      {report && (
        <Card title="Providers" actions={sample && <Badge tone="info">Sample data</Badge>}>
          {providers.length === 0 ? (
            <EmptyState icon={<ProvidersIcon />} title="No API providers yet">
              Providers show here once the gateway sells their API.
            </EmptyState>
          ) : (
            <DataTable
              embedded
              label="API providers"
              columns={columns}
              rows={sortRows(providers, columns, sort)}
              rowKey={(p) => p.id}
              sort={sort}
              onSortChange={setSort}
              minWidth={950}
            />
          )}
        </Card>
      )}

      {current && (
        <div ref={detailRef} className="scroll-mt-4">
          <ProviderDetailCard adapter={adapter} id={current} cauceFeeBps={report?.cauceFeeBps ?? 0} sample={sample} />
        </div>
      )}
    </Page>
  );
}

// Sort values are numbers: ADA amounts in whole lovelace fit a double exactly
// well past any tab size here.
function providerColumns(current: string | undefined, pick: (id: string) => void, asOf: number): TableColumn<ProviderSummary>[] {
  return [
    {
      key: "name",
      header: "Provider",
      width: 180,
      sortValue: (p) => p.name,
      render: (p) => (
        <Button
          variant="link"
          aria-current={p.id === current ? "true" : undefined}
          className={p.id === current ? "text-ink underline underline-offset-[3px]" : undefined}
          onClick={() => pick(p.id)}
        >
          {p.name}
        </Button>
      ),
    },
    { key: "calls", header: "Paid calls", num: true, width: 130, sortValue: (p) => p.paidCalls, render: (p) => p.paidCalls.toLocaleString("en-US") },
    { key: "earned", header: "Earned", num: true, width: 150, sortValue: (p) => Number(p.earnedLovelace), render: (p) => formatAda(p.earnedLovelace) },
    { key: "claimed", header: "Claimed", num: true, width: 150, sortValue: (p) => Number(p.claimedLovelace), render: (p) => formatAda(p.claimedLovelace) },
    {
      key: "unclaimed",
      header: "Unclaimed",
      num: true,
      sortValue: (p) => Number(p.unclaimedLovelace),
      width: 200,
      render: (p) => (
        <span className="inline-flex items-center gap-2">
          {p.expiringLovelace > 0n && <Badge tone="warn">Expiring</Badge>}
          {formatAda(p.unclaimedLovelace)}
        </span>
      ),
    },
    {
      key: "last",
      header: "Last call",
      width: 140,
      sortValue: (p) => p.lastCallAt ?? 0,
      render: (p) => (p.lastCallAt ? formatAgo(p.lastCallAt, asOf) : <span className="text-ink-mid">None yet</span>),
    },
  ];
}

function Totals({ providers }: { providers: readonly ProviderSummary[] }) {
  const t = totals(providers);
  const active = providers.filter((p) => p.paidCalls > 0).length;
  return (
    <MetricGroup title="All providers" columns={4}>
      <Metric label="Paid calls" value={t.paidCalls.toLocaleString("en-US")} detail={`across ${active} of ${providers.length} providers`} />
      <Metric label="Earned" value={formatAda(t.earnedLovelace)} detail="Signed vouchers, all tabs" compact />
      <Metric
        label="Claimed"
        value={formatAda(t.claimedLovelace)}
        detail={`${formatAda(t.receivedLovelace)} paid out after Cauce's fee`}
        compact
      />
      <Metric
        label="Unclaimed"
        value={formatAda(t.unclaimedLovelace)}
        detail={
          [
            t.expiringLovelace > 0n ? `${formatAda(t.expiringLovelace)} on tabs expiring within 24 h` : "Waiting for the next batch claim",
            t.lapsedLovelace > 0n ? `${formatAda(t.lapsedLovelace)} lapsed on expired tabs` : undefined,
          ]
            .filter(Boolean)
            .join(" · ")
        }
        compact
      />
    </MetricGroup>
  );
}

function MetricsSkeleton() {
  return (
    <SkeletonRegion label="Loading the API providers" className="grid grid-cols-2 gap-3 wide:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="grid gap-2 rounded-lg bg-surface p-4 shadow-card">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-28" />
        </div>
      ))}
    </SkeletonRegion>
  );
}
