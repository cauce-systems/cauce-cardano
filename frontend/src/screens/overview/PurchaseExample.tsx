import { Badge, CauceMark, CheckIcon } from "../../ui";

// The purchase from the demo run of Dec 11 (docs/pitch/pitch.html): Claude
// bought a 2 ADA call and the pool went from 100.00 to 100.02 ADA.
const EVENTS = [
  { where: "Cardano", what: "Order locked by the agent", amount: "2.04 ADA" },
  { where: "Base", what: "API paid by the relayer", amount: "in USDC" },
  { where: "Cardano", what: "Order released to the pool", amount: "2.04 ADA" },
] as const;

export function PurchaseExample() {
  return (
    <figure className="m-0 grid gap-6 glass rounded-2xl p-4 wide:p-6">
      <figcaption className="flex items-center justify-between gap-3">
        <span className="title-3">Claude buys an API call</span>
        <Badge tone="ok">Settled</Badge>
      </figcaption>

      <dl className="m-0 grid gap-2">
        <Row label="API price" value="2.00 ADA" />
        <Row label="Pool fee, 1%" value="0.02 ADA" />
        <Row label="Cauce fee, 1%" value="0.02 ADA" />
        <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-rule pt-4">
          <dt className="title-3">The agent pays</dt>
          <dd className="heading-5 m-0 tabular-nums">2.04 ADA</dd>
        </div>
      </dl>

      <ol className="m-0 grid list-none gap-4 p-0">
        {EVENTS.map((e) => (
          <li key={e.what} className="flex items-center gap-3">
            <span className="grid size-8 flex-none place-items-center rounded-full bg-accent-wash text-accent-ink">
              <CheckIcon size={16} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="title-4 block">{e.what}</span>
              <span className="body-6 block text-ink-mid">{e.where}</span>
            </span>
            <span className="title-4 flex-none tabular-nums">{e.amount}</span>
          </li>
        ))}
      </ol>

      <div className="flex items-center gap-3 rounded-lg bg-ground/60 p-3">
        <CauceMark size={32} />
        <p className="body-6 m-0 text-ink-mid">
          The pool went from 100.00 to <span className="font-medium text-ink">100.02&nbsp;ADA</span>. From our demo run on a
          local devnet, December 11.
        </p>
      </div>
    </figure>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="body-6 text-ink-mid">{label}</dt>
      <dd className="title-4 m-0 tabular-nums">{value}</dd>
    </div>
  );
}
