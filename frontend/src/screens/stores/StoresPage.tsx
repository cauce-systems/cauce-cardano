import { useState } from "react";
import { formatAgo } from "../../providers/format";
import { formatPrice, formatUsd, storesAdapter, type Purchase, type StoreProduct, type StoresAdapter, type StoresReport, type StoreSummary } from "../../stores";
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
  Skeleton,
  SkeletonRegion,
  sortRows,
  type Sort,
  type TableColumn,
} from "../../ui";
import { useWallet } from "../../wallet/WalletProvider";
import { StoresIcon } from "./StoresIcon";
import { useStores } from "./useStores";

export function StoresPage({ adapter = storesAdapter }: { adapter?: StoresAdapter }) {
  const { network } = useWallet();
  const { report, error, refresh } = useStores(adapter);
  const sample = report?.source === "sample";

  return (
    <Page title="Stores" description="Products, stock and purchases of the online stores that sell to agents, paid in USDC on Base.">
      {sample && (
        <Notice tone="info" title="Sample data">
          No store is connected for {network}, so every product, stock level and purchase on this screen is simulated. Start the
          stack (it writes STORES_URL and RELAYER_URL to .env) to see a real store.
        </Notice>
      )}

      {error && (
        <Notice
          tone="error"
          title="Couldn't read the stores"
          action={
            <Button variant="link" onClick={refresh}>
              Retry
            </Button>
          }
        >
          {error} If the stack isn't running any more, restart it, or blank STORES_URL and RELAYER_URL in .env to see the sample data.
        </Notice>
      )}

      {report && report.skipped > 0 && (
        <Notice tone="warning" title="Some products are not shown">
          {report.skipped} {report.skipped === 1 ? "product" : "products"} from the seller didn't pass the checks (a price or a count that isn't a plain number) and {report.skipped === 1 ? "is" : "are"} left out.
        </Notice>
      )}

      {report ? <Totals stores={report.stores} /> : !error && <MetricsSkeleton />}

      {report && report.stores.length === 0 && (
        <Card title="Catalog" actions={sample && <Badge tone="info">Sample data</Badge>}>
          <EmptyState icon={<StoresIcon />} title="No stores yet">
            A store shows here once the seller lists it. Import a catalog from a CSV file or a WooCommerce shop.
          </EmptyState>
        </Card>
      )}

      {report?.stores.map((store) => (
        <Card key={store.storeId} title={store.name} actions={sample && <Badge tone="info">Sample data</Badge>}>
          <Catalog store={store} />
          <p className="mt-3 mb-0 text-small text-ink-mid">
            Sold counts every purchase from the store, also direct ones. Orders and revenue count only what went through the relayer.
          </p>
        </Card>
      ))}

      {report && report.stores.length > 0 && <Purchases report={report} sample={sample} />}
    </Page>
  );
}

function Totals({ stores }: { stores: readonly StoreSummary[] }) {
  const orders = stores.reduce((n, s) => n + s.orders, 0);
  const revenue = stores.reduce((n, s) => n + s.revenueMicroUsd, 0n);
  const left = stores.reduce((n, s) => n + s.itemsLeft, 0);
  const products = stores.reduce((n, s) => n + s.products.length, 0);
  return (
    <MetricGroup title="All stores" columns={3}>
      <Metric label="Orders" value={orders.toLocaleString("en-US")} detail={`across ${stores.length} ${stores.length === 1 ? "store" : "stores"}`} />
      <Metric label="Revenue" value={formatUsd(revenue)} detail="Paid by agents in USDC on Base" compact />
      <Metric label="Items left" value={left.toLocaleString("en-US")} detail={`in ${products} ${products === 1 ? "product" : "products"}`} />
    </MetricGroup>
  );
}

function Catalog({ store }: { store: StoreSummary }) {
  const [sort, setSort] = useState<Sort>({ key: "sold", dir: "descending" });
  if (store.products.length === 0) {
    return (
      <EmptyState icon={<StoresIcon />} title="No products yet">
        This store lists nothing for sale.
      </EmptyState>
    );
  }
  return (
    <DataTable
      embedded
      label={`${store.name} catalog`}
      columns={productColumns}
      rows={sortRows(store.products, productColumns, sort)}
      rowKey={(p) => p.sku}
      sort={sort}
      onSortChange={setSort}
      minWidth={700}
    />
  );
}

// Names and descriptions are the store's own text: rendered as text, never as markup.
const productColumns: TableColumn<StoreProduct>[] = [
  {
    key: "name",
    header: "Product",
    width: 300,
    sortValue: (p) => p.name,
    render: (p) => (
      <span className="grid gap-0.5">
        <span className="font-semibold">{p.name}</span>
        {p.description && <span className="line-clamp-1 text-small text-ink-mid">{p.description}</span>}
      </span>
    ),
  },
  { key: "price", header: "Price", num: true, width: 110, sortValue: (p) => Number(p.priceUsd), render: (p) => formatPrice(p.priceUsd) },
  {
    key: "stock",
    header: "In stock",
    num: true,
    width: 170,
    sortValue: (p) => p.stock,
    render: (p) => (
      <span className="inline-flex items-center gap-2">
        {p.stock === 0 && <Badge tone="warn">Sold out</Badge>}
        {p.stock.toLocaleString("en-US")}
      </span>
    ),
  },
  { key: "sold", header: "Sold", num: true, width: 110, sortValue: (p) => p.sold, render: (p) => p.sold.toLocaleString("en-US") },
];

function Purchases({ report, sample }: { report: StoresReport; sample: boolean }) {
  const many = report.stores.length > 1;
  const names = new Map(report.stores.map((s) => [s.storeId, s.name]));
  const columns: TableColumn<Purchase>[] = [
    { key: "name", header: "Product", width: 280, render: (p) => <span className="font-semibold">{p.name}</span> },
    ...(many ? [{ key: "store", header: "Store", width: 180, render: (p: Purchase) => names.get(p.storeId) ?? p.storeId }] : []),
    { key: "price", header: "Paid", num: true, width: 120, render: (p) => formatPrice(p.priceUsd) },
    { key: "at", header: "When", width: 150, render: (p) => formatAgo(p.at, report.asOf) },
  ];
  return (
    <Card title="Latest purchases" actions={sample && <Badge tone="info">Sample data</Badge>}>
      {report.purchases.length === 0 ? (
        <EmptyState icon={<StoresIcon />} title="No purchases yet">
          Purchases show here once an agent buys from a store.
        </EmptyState>
      ) : (
        <DataTable embedded label="Latest purchases" columns={columns} rows={report.purchases} rowKey={(p) => p.orderHash} minWidth={620} />
      )}
    </Card>
  );
}

function MetricsSkeleton() {
  return (
    <SkeletonRegion label="Loading the stores" className="grid grid-cols-2 gap-3 wide:grid-cols-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="grid gap-2 glass rounded-2xl p-4">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-28" />
        </div>
      ))}
    </SkeletonRegion>
  );
}
