import type { ReactNode } from 'react'
import { cn } from './lib/cn'

// A grey block holding the place of data that hasn't arrived. Shape it like
// the real content (a name's length, a row's height) so nothing shifts when it
// loads. Decorative: SkeletonRegion is what announces the loading.
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn('block max-w-full rounded-md bg-rule-strong animate-skeleton motion-reduce:animate-none', className)} />
}

export function SkeletonRegion({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  )
}
