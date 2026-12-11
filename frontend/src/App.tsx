import { chain, configError, PROVIDER_LABEL } from "./env";
import { DesignPage } from "./screens/DesignPage";
import { OverviewPage } from "./screens/OverviewPage";
import { PoolPage } from "./screens/pool/PoolPage";
import { PointsPage } from "./screens/points/PointsPage";
import { ProvidersPage } from "./screens/providers/ProvidersPage";
import { poolSource } from "./pool";
import { WalletProvider } from "./wallet/WalletProvider";
import {
  AppShell,
  Badge,
  DashboardIcon,
  Notice,
  PointsIcon,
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
  { href: "#/points", label: "Loyalty points", icon: PointsIcon },
];

function Screen({ route }: { route: string }) {
  switch (route) {
    case "#/pool":
      return <PoolPage />;
    case "#/providers":
      return <ProvidersPage />;
    case "#/points":
      return <PointsPage />;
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
      <WalletProvider network={chain.network} allowSample={poolSource === "sample"}>
        <AppShell
          nav={NAV}
          current={route}
          status={
            <Badge tone={chain.label === "devnet" ? "info" : "ok"} className="w-fit bg-chrome-active text-chrome-ink">
              {chain.label}
            </Badge>
          }
          footer={<span>Chain data: {PROVIDER_LABEL[chain.provider.kind]}</span>}
        >
          {configError && (
            <Notice tone="warning" title="Using preprod" className="m-5 mb-0 wide:mx-8">
              {configError} Fix it in the root .env and restart `just frontend`.
            </Notice>
          )}
          <Screen route={route} />
        </AppShell>
      </WalletProvider>
    </ToastProvider>
  );
}
