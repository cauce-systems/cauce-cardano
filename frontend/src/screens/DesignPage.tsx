import { useState } from "react";
import {
  AmountInput,
  Badge,
  Button,
  Card,
  ColumnChart,
  ConfirmModal,
  CopyButton,
  DataTable,
  DepositIcon,
  EmptyState,
  FormField,
  Input,
  Metric,
  MetricGroup,
  Notice,
  Page,
  RankedBars,
  RedeemIcon,
  SegmentedControl,
  Skeleton,
  sortRows,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast,
  WalletIcon,
  type Sort,
  type TableColumn,
} from "../ui";

// A living reference of the design system, at #/design. Every value here is
// sample data, labelled as such.

type Row = { id: string; provider: string; calls: number; earned: number; status: "settled" | "pending" };

const ROWS: Row[] = [
  { id: "1", provider: "Weather API", calls: 1240, earned: 31.2, status: "settled" },
  { id: "2", provider: "Geocoding", calls: 860, earned: 18.9, status: "settled" },
  { id: "3", provider: "Image tagging", calls: 312, earned: 12.4, status: "pending" },
];

const ada = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ADA`;

const COLUMNS: TableColumn<Row>[] = [
  { key: "provider", header: "Provider", render: (r) => r.provider, sortValue: (r) => r.provider },
  { key: "calls", header: "Paid calls", num: true, width: 140, render: (r) => r.calls.toLocaleString("en-US"), sortValue: (r) => r.calls },
  { key: "earned", header: "Earned", num: true, width: 140, render: (r) => ada(r.earned), sortValue: (r) => r.earned },
  {
    key: "status",
    header: "Status",
    width: 130,
    render: (r) => <Badge tone={r.status === "settled" ? "ok" : "warn"}>{r.status === "settled" ? "Settled" : "Pending"}</Badge>,
  },
];

export function DesignPage() {
  const toast = useToast();
  const [sort, setSort] = useState<Sort>(null);
  const [confirm, setConfirm] = useState(false);
  const [range, setRange] = useState<"7d" | "30d" | "all">("30d");
  const [amount, setAmount] = useState("");

  return (
    <Page
      title="Design system"
      description="Tokens and components for the Cauce dashboard."
      actions={<Badge tone="info">Sample data</Badge>}
    >
      <MetricGroup title="Metric" columns={4}>
        <Metric label="Share value" value="1.0421" change={{ text: "+0.8%", tone: "good" }} detail="vs last week" trend={[1, 1.004, 1.01, 1.018, 1.03, 1.042]} />
        <Metric label="Pool on Cardano" value={ada(48210)} compact />
        <Metric label="Outside Cardano" value={ada(6300)} compact detail="Cap 10,000 ADA" />
        <Metric label="Failed releases" value="2" attention />
      </MetricGroup>

      <div className="grid gap-4 wide:grid-cols-2">
        <Card title="Buttons">
          <div className="flex flex-wrap gap-2">
            <Button><DepositIcon />Deposit</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline"><RedeemIcon />Redeem</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger" onClick={() => setConfirm(true)}>Danger</Button>
            <Button loading loadingText="Submitting">Submit</Button>
            <Button variant="link">Link</Button>
          </div>
        </Card>

        <Card title="Form">
          <div className="grid gap-4">
            <FormField label="Amount" htmlFor="ds-amount" hint="Minimum 10 ADA." required>
              <AmountInput id="ds-amount" unit="ADA" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </FormField>
            <FormField label="Address" htmlFor="ds-address" error="That isn't a preprod address.">
              <Input id="ds-address" defaultValue="addr1…" />
            </FormField>
            <SegmentedControl
              label="Range"
              value={range}
              onChange={setRange}
              options={[
                { value: "7d", label: "7 days" },
                { value: "30d", label: "30 days" },
                { value: "all", label: "All" },
              ]}
            />
          </div>
        </Card>
      </div>

      <Card title="Messages">
        <div className="grid gap-3">
          <Notice tone="error" title="Deposit failed" action={<Button variant="link">Retry</Button>}>
            Another deposit used the pool at the same time. Nothing was charged.
          </Notice>
          <Notice tone="warning" title="Close to the outside-Cardano cap" />
          <Notice tone="success" title="Redeemed 120 shares" />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => toast.show({ title: "Deposit submitted", description: "250 ADA · waiting for confirmation" })}>
              Success toast
            </Button>
            <Button variant="outline" onClick={() => toast.show({ title: "Wallet disconnected", tone: "error", action: { label: "Reconnect", onClick: () => {} } })}>
              Error toast
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge tone="ok">Settled</Badge>
            <Badge tone="warn">Pending</Badge>
            <Badge tone="info">Preprod</Badge>
            <Badge tone="danger">Refunded</Badge>
            <Badge tone="off">Expired</Badge>
          </div>
        </div>
      </Card>

      <Tabs defaultValue="table">
        <TabsList>
          <TabsTrigger value="table">Table</TabsTrigger>
          <TabsTrigger value="charts">Charts</TabsTrigger>
          <TabsTrigger value="states">States</TabsTrigger>
        </TabsList>
        <TabsContent value="table">
          <DataTable label="Providers" columns={COLUMNS} rows={sortRows(ROWS, COLUMNS, sort)} rowKey={(r) => r.id} sort={sort} onSortChange={setSort} />
        </TabsContent>
        <TabsContent value="charts">
          <div className="grid gap-4 wide:grid-cols-2">
            <Card title="Deposits per day">
              <ColumnChart
                title="Deposits per day"
                format={ada}
                data={[120, 80, 260, 140, 90, 310, 180].map((v, i, a) => ({ label: `Dec ${4 + i}`, value: v, highlight: i === a.length - 1 }))}
              />
            </Card>
            <Card title="Earnings by provider">
              <RankedBars title="Earnings by provider" format={ada} data={ROWS.map((r) => ({ label: r.provider, value: r.earned }))} />
            </Card>
          </div>
        </TabsContent>
        <TabsContent value="states">
          <div className="grid gap-4 wide:grid-cols-2">
            <EmptyState icon={<WalletIcon />} title="No wallet connected">
              Connect a CIP-30 wallet to deposit.
            </EmptyState>
            <Card title="Loading">
              <div className="grid gap-2">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-8 w-28" />
                <Skeleton className="h-4 w-56" />
              </div>
            </Card>
            <Card title="Copy">
              <div className="flex items-center gap-2 font-mono text-small text-ink-mid">
                addr_test1qz…8k3f
                <CopyButton value="addr_test1qz8k3f" label="Copy the address" />
              </div>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      <ConfirmModal
        open={confirm}
        onOpenChange={setConfirm}
        title="Redeem 120 shares?"
        description="You get about 125 ADA back. This can't be undone."
        confirmLabel="Redeem"
        onConfirm={() => new Promise((r) => setTimeout(r, 900))}
      />
    </Page>
  );
}
