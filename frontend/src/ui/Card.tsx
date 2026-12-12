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
    <section className={cn('glass rounded-2xl p-5', className)}>
      {(title || actions) && (
        <div className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="title-1 m-0 font-semibold text-ink">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}
