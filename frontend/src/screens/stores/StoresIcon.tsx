import { StorefrontIcon } from "@phosphor-icons/react";

// Local to this screen: the shared icon set (ui/icons.tsx) is being aligned in
// another change, and a storefront is the one icon this screen adds.
export function StoresIcon({ size = 20, className }: { size?: number; className?: string }) {
  return <StorefrontIcon size={size} weight="regular" className={className} aria-hidden="true" focusable="false" />;
}
