import { useState, type ReactNode } from "react";
import { formatAda } from "../../pool/amounts";
import {
  formatAgo,
  formatDateTime,
  formatExpiry,
  EXPIRING_SOON_MS,
  shortTab,
  tabKey,
  type Claim,
  type PaidCall,
  type ProviderDetail,
  type ProvidersAdapter,
  type Tab,
} from "../../providers";
import {
  Badge,
  Button,
  Card,
  ColumnChart,
  CopyButton,
  DataTable,
  EmptyState,
  Notice,
  ProvidersIcon,
  Skeleton,
  SkeletonRegion,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type TableColumn,
} from "../../ui";
import { shortAddress } from "../../wallet/cip30";
import { useProviderDetail } from "./useProviders";

export function ProviderDetailCard({
  adapter,
  id,
  cauceFeeBps,
  sample,
}: {
  adapter: ProvidersAdapter;
  id: string;
  // Today's fee, for the copy. Each claim carries the fee it paid.
  cauceFeeBps: number;
  sample: boolean;
}) {
  const { detail, error, retry } = useProviderDetail(adapter, id);

  if (error)
    return (
      <Notice
        tone="error"
        title="Couldn't read this provider"
        action={
          <Button variant="link" onClick={retry}>
            Retry
          </Button>
        }
      >
        {error}
      </Notice>
    );

  if (!detail)
    return (
      <Card>
        <SkeletonRegion label="Loading the provider" className="grid gap-3">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-72" />
          <Skeleton className="h-32 w-full" />
        </SkeletonRegion>
      </Card>
    );

  const asOf = detail.asOf;
  return (
    <Card title={detail.name} actions={sample && <Badge tone="info">Sample data</Badge>}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
        <dl className="m-0 grid grid-cols-2 gap-4 wide:grid-cols-4">
          <Fact label="Endpoint" value={<span className="block truncate" title={detail.endpoint}>{detail.endpoint}</span>} />
          <Fact
            label="Paid to"
            value={
              <span className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 truncate" title={detail.payee}>{shortAddress(detail.payee)}</span>
                <CopyButton value={detail.payee} label="Copy the provider's address" />
              </span>
            }
          />
          <Fact label="Open tabs" value={detail.openTabs} />
          <Fact label="Last call" value={detail.lastCallAt ? formatAgo(detail.lastCallAt, asOf) : "None yet"} />
        </dl>

        <dl className="m-0 grid grid-cols-2 gap-4 wide:grid-cols-4">
          <Figure label="Paid calls" value={detail.paidCalls.toLocaleString("en-US")} />
          <Figure label="Earned" value={formatAda(detail.earnedLovelace)} />
          <Figure
            label="Claimed"
            value={formatAda(detail.claimedLovelace)}
            note={`${formatAda(detail.receivedLovelace)} received`}
          />
          <Figure
            label="Unclaimed"
            value={formatAda(detail.unclaimedLovelace)}
            note={
              [
                detail.expiringLovelace > 0n ? `${formatAda(detail.expiringLovelace)} expires within 24 h` : undefined,
                detail.lapsedLovelace > 0n ? `${formatAda(detail.lapsedLovelace)} lapsed` : undefined,
              ]
                .filter(Boolean)
                .join(" · ") || undefined
            }
          />
        </dl>

        {detail.paidCalls > 0 && (
          <ColumnChart
            title={`${detail.name}: paid calls per day, last 7 days`}
            data={detail.callsPerDay.map((d, i) => ({ label: d.day, value: d.calls, highlight: i === 6 }))}
            format={(n) => `${n.toLocaleString("en-US")} calls`}
          />
        )}

        <DetailTabs detail={detail} adapter={adapter} asOf={asOf} cauceFeeBps={cauceFeeBps} />
      </div>
    </Card>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-small text-ink-mid">{label}</dt>
      <dd className="m-0 mt-1 min-w-0 text-body">{typeof value === "object" ? value : <span className="block truncate">{value}</span>}</dd>
    </div>
  );
}

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-small text-ink-mid">{label}</dt>
      <dd className="m-0 mt-1 font-semibold tracking-[-0.02em] text-h1 leading-tight tabular-nums">{value}</dd>
      {note && <dd className="m-0 mt-1 text-small text-ink-mid">{note}</dd>}
    </div>
  );
}

function DetailTabs({
  detail,
  adapter,
  asOf,
  cauceFeeBps,
}: {
  detail: ProviderDetail;
  adapter: ProvidersAdapter;
  asOf: number;
  cauceFeeBps: number;
}) {
  const [tab, setTab] = useState("calls");
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label={`${detail.name}: activity`}>
        <TabsTrigger value="calls">Recent calls</TabsTrigger>
        <TabsTrigger value="claims">Claims ({detail.claims.length})</TabsTrigger>
        <TabsTrigger value="tabs">Tabs ({detail.tabs.length})</TabsTrigger>
      </TabsList>
      <TabsContent value="calls">
        {detail.recentCalls.length === 0 ? (
          <EmptyState icon={<ProvidersIcon />} title="No paid calls yet">
            Calls show here once an agent opens a tab with this provider and pays with a voucher.
          </EmptyState>
        ) : (
          <>
            <DataTable embedded label={`${detail.name}: recent paid calls`} columns={callColumns(asOf)} rows={detail.recentCalls} rowKey={(c) => c.id} minWidth={720} />
            {detail.paidCalls > detail.recentCalls.length && (
              <p className="m-0 mt-3 text-small text-ink-mid">
                The newest {detail.recentCalls.length} of {detail.paidCalls.toLocaleString("en-US")} paid calls.
              </p>
            )}
          </>
        )}
      </TabsContent>
      <TabsContent value="claims">
        {detail.claims.length === 0 ? (
          <EmptyState icon={<ProvidersIcon />} title="Nothing claimed yet">
            The gateway claims in batches, once a tab owes enough that Cauce's {cauceFeeBps / 100}% fee clears Cardano's
            minimum output.
          </EmptyState>
        ) : (
          <DataTable embedded label={`${detail.name}: claims`} columns={claimColumns(adapter)} rows={detail.claims} rowKey={(c) => c.txHash} minWidth={860} />
        )}
      </TabsContent>
      <TabsContent value="tabs">
        {detail.tabs.length === 0 ? (
          <EmptyState icon={<ProvidersIcon />} title="No tabs open">
            An agent prepays a tab for this provider before its first call.
          </EmptyState>
        ) : (
          <DataTable embedded label={`${detail.name}: prepaid tabs`} columns={tabColumns(asOf)} rows={detail.tabs} rowKey={(t) => tabKey(t.ref)} minWidth={1010} />
        )}
      </TabsContent>
    </Tabs>
  );
}

const Mono = ({ children }: { children: string }) => <span className="font-mono text-small">{children}</span>;

function callColumns(asOf: number): TableColumn<PaidCall>[] {
  return [
    { key: "at", header: "When", width: 130, render: (c) => <span title={formatDateTime(c.at)}>{formatAgo(c.at, asOf)}</span> },
    { key: "resource", header: "Resource", render: (c) => <Mono>{c.resource}</Mono> },
    { key: "tab", header: "Tab", width: 150, render: (c) => <Mono>{shortTab(c.tab)}</Mono> },
    { key: "price", header: "Price", num: true, width: 110, render: (c) => formatAda(c.priceLovelace) },
    { key: "voucher", header: "Voucher total", num: true, width: 140, render: (c) => formatAda(c.voucherLovelace) },
  ];
}

function claimColumns(adapter: ProvidersAdapter): TableColumn<Claim>[] {
  return [
    { key: "at", header: "When", width: 130, render: (c) => formatDateTime(c.at) },
    {
      key: "tx",
      header: "Transaction",
      width: 190,
      render: (c) => {
        const url = adapter.explorerUrl(c.txHash);
        const short = `${c.txHash.slice(0, 8)}…${c.txHash.slice(-6)}`;
        return (
          <span className="inline-flex items-center gap-1">
            {url ? (
              <a href={url} target="_blank" rel="noopener noreferrer" className="font-mono text-small text-accent hover:underline">
                {short}
              </a>
            ) : (
              <Mono>{short}</Mono>
            )}
            <CopyButton value={c.txHash} label="Copy the transaction hash" />
          </span>
        );
      },
    },
    { key: "tab", header: "Tab", width: 150, render: (c) => <Mono>{shortTab(c.tab)}</Mono> },
    { key: "amount", header: "Claimed", num: true, width: 130, render: (c) => formatAda(c.amountLovelace, 6) },
    { key: "fee", header: "Cauce fee", num: true, width: 130, render: (c) => formatAda(c.cauceFeeLovelace, 6) },
    { key: "payee", header: "Received", num: true, width: 130, render: (c) => formatAda(c.payeeLovelace, 6) },
  ];
}

function tabColumns(asOf: number): TableColumn<Tab>[] {
  return [
    { key: "tab", header: "Tab", width: 150, render: (t) => <Mono>{shortTab(t.ref)}</Mono> },
    { key: "owner", header: "Agent wallet", width: 170, render: (t) => <Mono>{shortAddress(t.owner)}</Mono> },
    { key: "earned", header: "Earned", num: true, width: 130, render: (t) => formatAda(t.voucherLovelace) },
    { key: "claimed", header: "Claimed", num: true, width: 130, render: (t) => formatAda(t.claimedLovelace) },
    {
      key: "unclaimed",
      header: "Unclaimed",
      num: true,
      width: 170,
      render: (t) =>
        t.expiry <= asOf && t.voucherLovelace > t.claimedLovelace ? (
          <span title="Expired before it was claimed: the owner takes it back">{formatAda(t.voucherLovelace - t.claimedLovelace)} lapsed</span>
        ) : (
          formatAda(t.voucherLovelace - t.claimedLovelace)
        ),
    },
    {
      key: "left",
      header: "Prepaid left",
      num: true,
      width: 140,
      render: (t) => (t.expiry <= asOf ? "—" : formatAda(t.claimableLovelace - (t.voucherLovelace - t.claimedLovelace))),
    },
    {
      key: "expiry",
      header: "Expires",
      width: 120,
      render: (t) =>
        t.expiry > asOf && t.expiry <= asOf + EXPIRING_SOON_MS && t.voucherLovelace > t.claimedLovelace ? (
          <Badge tone="warn">{formatExpiry(t.expiry, asOf)}</Badge>
        ) : (
          formatExpiry(t.expiry, asOf)
        ),
    },
  ];
}
