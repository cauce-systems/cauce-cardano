import type { ReactNode } from 'react'
import { cn } from './lib/cn'

// What shows when there is nothing yet, and how to get something there: a
// small icon, a line that says what's missing and, below, how to add it (it can
// carry a `Button variant="link"`). Not a giant button.
export function EmptyState({
  icon,
  title,
  children,
  className,
}: {
  icon: ReactNode
  title: string
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('grid justify-items-center gap-1 rounded-lg border border-dashed border-rule-strong px-4 py-6 text-center', className)}>
      <span aria-hidden="true" className="mb-1 inline-flex size-10 items-center justify-center rounded-full bg-accent-wash text-accent [&_svg]:size-5">
        {icon}
      </span>
      <p className="m-0 text-body font-semibold">{title}</p>
      {children && <p className="m-0 text-small text-ink-mid">{children}</p>}
    </div>
  )
}
