import { chain } from "./env";

const PROVIDER_LABEL = {
  devnet: "Local devnet",
  blockfrost: "Blockfrost",
  koios: "Koios",
} as const;

// Dashboard shell. The pool (deposit, share value, redeem) lands in #23 and
// provider earnings in #24.
export function App() {
  return (
    <main className="shell">
      <header>
        <h1>Cauce</h1>
        <p className="muted">Dashboard</p>
      </header>
      <dl className="status">
        <div>
          <dt>Network</dt>
          <dd data-testid="network">{chain.network}</dd>
        </div>
        <div>
          <dt>Chain data</dt>
          <dd data-testid="provider">
            {PROVIDER_LABEL[chain.provider.kind]}
          </dd>
        </div>
      </dl>
    </main>
  );
}
