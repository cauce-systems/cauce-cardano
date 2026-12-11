import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from './lib/cn'

type Gap = 1 | 2 | 3 | 4 | 5 | 6 | 8
type Align = 'start' | 'center' | 'end' | 'stretch' | 'baseline'
type Justify = 'start' | 'center' | 'end' | 'between' | 'around'

// Literal class maps, not interpolation: Tailwind only generates classes that
// appear as exact strings in the source.
const GAP: Record<Gap, string> = { 1: 'gap-1', 2: 'gap-2', 3: 'gap-3', 4: 'gap-4', 5: 'gap-5', 6: 'gap-6', 8: 'gap-8' }
const ALIGN: Record<Align, string> = {
  start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch', baseline: 'items-baseline',
}
const JUSTIFY: Record<Justify, string> = {
  start: 'justify-start', center: 'justify-center', end: 'justify-end', between: 'justify-between', around: 'justify-around',
}

export function Stack({
  direction = 'column',
  gap = 4,
  align,
  justify,
  wrap,
  className,
  children,
  ...props
}: {
  direction?: 'row' | 'column'
  gap?: Gap
  align?: Align
  justify?: Justify
  wrap?: boolean
  children?: ReactNode
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex',
        direction === 'row' ? 'flex-row' : 'flex-col',
        GAP[gap],
        align && ALIGN[align],
        justify && JUSTIFY[justify],
        wrap && 'flex-wrap',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}
