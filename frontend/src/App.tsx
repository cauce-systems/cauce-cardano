import { chain, PROVIDER_LABEL } from "./env";
import { DesignPage } from "./screens/DesignPage";
import { OverviewPage } from "./screens/OverviewPage";
import { PlaceholderPage } from "./screens/PlaceholderPage";
import {
  AppShell,
  Badge,
  DashboardIcon,
  PoolIcon,
  ProvidersIcon,
  ToastProvider,
  type NavItem,
} from "./ui";
import { useRoute } from "./useRoute";

const NAV: readonly NavItem[] = [
  { href: "#/", label: "Overview", icon: DashboardIcon },
  { href: "#/pool", label: "Pool", icon: PoolIcon },
  { href: "#/providers", label: "API providers", icon: ProvidersIcon },
];

function Screen({ route }: { route: string }) {
  switch (route) {
    case "#/pool":
      return (
        <PlaceholderPage
          title="Pool"
          description="Deposit, track share value and redeem."
        />
      );
    case "#/providers":
      return (
        <PlaceholderPage
          title="API providers"
          description="Paid calls and earnings per provider."
        />
      );
    case "#/design":
      return <DesignPage />;
    default:
      return <OverviewPage />;
  }
}

export function App() {
  const route = useRoute();
  return (
    <ToastProvider>
      <AppShell
        nav={NAV}
        current={route}
        footer={
          <div className="grid gap-1">
            <Badge tone="ok" className="w-fit bg-chrome-active text-chrome-ink">
              {chain.network}
            </Badge>
            <span>Chain data: {PROVIDER_LABEL[chain.provider.kind]}</span>
          </div>
        }
      >
        <Screen route={route} />
      </AppShell>
    </ToastProvider>
  );
}
