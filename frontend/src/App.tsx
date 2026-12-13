import { chain, configError, PROVIDER_LABEL } from "./env";
import { DesignPage } from "./screens/DesignPage";
import { REPO_URL } from "./screens/overview/content";
import { OverviewPage } from "./screens/overview/OverviewPage";
import { NetworkPage } from "./screens/network/NetworkPage";
import { PoolPage } from "./screens/pool/PoolPage";
import { PointsPage } from "./screens/points/PointsPage";
import { ProvidersPage } from "./screens/providers/ProvidersPage";
import { StoresIcon } from "./screens/stores/StoresIcon";
import { StoresPage } from "./screens/stores/StoresPage";
import { poolSource } from "./pool";
import { WalletProvider } from "./wallet/WalletProvider";
import {
  AppShell,
  Badge,
  DashboardIcon,
  ExternalIcon,
  Logo,
  NetworkIcon,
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
  { href: "#/stores", label: "Stores", icon: StoresIcon },
  { href: "#/network", label: "Agent network", icon: NetworkIcon },
  { href: "#/points", label: "Loyalty points", icon: PointsIcon },
];

function Screen({ route }: { route: string }) {
  switch (route) {
    case "#/pool":
      return <PoolPage />;
    case "#/providers":
      return <ProvidersPage />;
    case "#/stores":
      return <StoresPage />;
    case "#/network":
      return <NetworkPage />;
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
            <Badge tone={chain.label === "devnet" ? "info" : "ok"}>
              {chain.label}
            </Badge>
          }
          footer={<Footer />}
        >
          {configError && (
            <Notice tone="warning" title="Using preprod" className="mx-4 mt-4 wide:mx-8">
              {configError} Fix it in the root .env and restart `just frontend`.
            </Notice>
          )}
          <Screen route={route} />
        </AppShell>
      </WalletProvider>
    </ToastProvider>
  );
}

function Footer() {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-t border-rule pt-8 text-ink-mid">
      <span className="text-ink">
        <Logo size="sm" />
      </span>
      <span className="body-6">
        {chain.label}, read through {PROVIDER_LABEL[chain.provider.kind]}
      </span>
      <nav aria-label="Project" className="title-4 flex flex-wrap gap-x-6 gap-y-2">
        <FooterLink href={REPO_URL}>Source code</FooterLink>
        <FooterLink href={`${REPO_URL}/blob/main/docs/how-it-works.md`}>Documentation</FooterLink>
      </nav>
    </div>
  );
}

function FooterLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      className="flex items-center gap-1 rounded-sm text-ink-mid no-underline transition-colors duration-300 ease-settle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      {children}
      <ExternalIcon size={16} />
    </a>
  );
}
