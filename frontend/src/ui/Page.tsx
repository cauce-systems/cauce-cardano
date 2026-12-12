import type { ReactNode } from 'react'
import { cn } from './lib/cn'

// A screen's content column: centered, up to 1100px, with a real <h1> and optional actions on the right. Every screen shares the same
// width, so content doesn't change width when navigating.
export function Page({
  title,
  description,
  actions,
  className,
  children,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn('mx-auto flex w-full max-w-[1140px] flex-1 flex-col gap-6 px-4 py-6 wide:p-8', className)}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-display-lg leading-tight font-semibold tracking-[-0.02em] text-ink">{title}</h1>
          {description && <p className="mt-1 text-body text-ink-mid">{description}</p>}
        </div>
        {actions && <div className="flex flex-none items-center gap-2">{actions}</div>}
      </div>
      {/* minmax(0,1fr): a wide table scrolls inside its card instead of
          widening the page on a phone. */}
      <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-4">{children}</div>
    </div>
  )
}
