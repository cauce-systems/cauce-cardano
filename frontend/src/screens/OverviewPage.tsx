import { chain, PROVIDER_LABEL } from "../env";
import { Card, Page } from "../ui";

export function OverviewPage() {
  return (
    <Page title="Overview" description="Agent payments settled on Cardano.">
      <Card title="Connection">
        <dl className="grid grid-cols-2 gap-4 wide:grid-cols-3">
          <div>
            <dt className="text-small text-ink-mid">Network</dt>
            <dd data-testid="network" className="mt-1 font-semibold">
              {chain.network}
            </dd>
          </div>
          <div>
            <dt className="text-small text-ink-mid">Chain data</dt>
            <dd data-testid="provider" className="mt-1 font-semibold">
              {PROVIDER_LABEL[chain.provider.kind]}
            </dd>
          </div>
        </dl>
      </Card>
    </Page>
  );
}
