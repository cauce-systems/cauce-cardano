import type { ReactNode } from 'react'
import { cn } from './lib/cn'

export function Card({
  title,
  actions,
  children,
  className,
}: {
  title?: string
  // Optional controls on the right of the title row.
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('rounded-lg bg-surface p-5 shadow-card', className)}>
      {(title || actions) && (
        <div className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="text-h2 font-semibold text-ink">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}
