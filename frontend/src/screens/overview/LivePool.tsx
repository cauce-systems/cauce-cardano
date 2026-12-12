import { formatAda, poolAdapter, poolValue, shareValueLovelace, type PoolAdapter } from "../../pool";
import { Badge, Button, Notice, Skeleton, SkeletonRegion } from "../../ui";
import { usePool } from "../pool/usePool";

// The pool's own numbers, read the same way the Pool screen reads them. They
// say where they come from: the chain, or sample data.
export function LivePool({ network, adapter = poolAdapter }: { network: string; adapter?: PoolAdapter }) {
  const { pool, error, refresh } = usePool(adapter, undefined, undefined);

  if (error && !pool) {
    return (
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
    );
  }

  const stats = pool && [
    { label: "In the pool", value: formatAda(poolValue(pool), 0) },
    { label: "Value of one share", value: formatAda(shareValueLovelace(pool), 4) },
    { label: "Working on Base", value: formatAda(pool.outsideLovelace, 0) },
  ];

  return (
    <section aria-label="The pool right now" className="grid gap-6 glass rounded-2xl p-4 wide:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="title-3 m-0">The pool right now</h2>
        {pool &&
          (pool.source === "chain" ? (
            <Badge tone="ok">Live from {network}</Badge>
          ) : (
            <Badge tone="info">Sample data</Badge>
          ))}
      </div>
      {stats ? (
        <dl className="m-0 grid gap-6 wide:grid-cols-3">
          {stats.map((s) => (
            <div key={s.label}>
              <dt className="body-6 text-ink-mid">{s.label}</dt>
              <dd className="heading-3 m-0 mt-1 tabular-nums">{s.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <SkeletonRegion label="Loading the pool" className="grid gap-6 wide:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i}>
              <Skeleton className="h-5 w-24" />
              <Skeleton className="mt-1 h-8 w-40 wide:h-10" />
            </div>
          ))}
        </SkeletonRegion>
      )}
    </section>
  );
}
