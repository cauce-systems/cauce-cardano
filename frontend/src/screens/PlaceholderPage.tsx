import { EmptyState, Page, PoolIcon } from "../ui";

// A screen whose data isn't wired yet.
export function PlaceholderPage({ title, description }: { title: string; description: string }) {
  return (
    <Page title={title} description={description}>
      <EmptyState icon={<PoolIcon />} title="Not connected yet">
        This screen fills in once the contracts are deployed on preprod.
      </EmptyState>
    </Page>
  );
}
