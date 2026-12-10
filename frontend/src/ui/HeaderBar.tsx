import type { ReactNode } from 'react'
import { cn } from './lib/cn'

// The top bar: frosted glass, 56px min height, a hairline underneath.
// Location on the left; whoever uses it pushes the rest to the right.
export function HeaderBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <header
      className={cn(
        'sticky top-0 z-[1] flex min-h-14 flex-none items-center gap-3 border-b border-rule bg-surface/85 px-5 backdrop-blur-[14px]',
        className,
      )}
    >
      {children}
    </header>
  )
}
