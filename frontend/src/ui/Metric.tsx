import type { ReactNode } from 'react'
import { Sparkline } from './charts'
import { cn } from './lib/cn'

// How much it changed against a named period ("+1.2% vs last week"). The color
// says whether that's good, not whether it went up.
export type Change = { text: string; tone: 'good' | 'bad' | 'neutral' }

const CHANGE_TONE = { good: 'text-ok', bad: 'text-danger', neutral: 'text-ink-mid' } as const

// A headline number. `attention`: something someone has to act on; the color
// goes on the number, and only when it isn't zero.
export function Metric({
  label,
  value,
  detail,
  change,
  trend,
  attention = false,
  compact = false,
  className,
}: {
  label: string
  value: ReactNode
  // A small line under the number: the breakdown, or since when.
  detail?: ReactNode
  change?: Change
  // Recent periods, oldest first: an axis-free line under the number.
  trend?: readonly number[]
  attention?: boolean
  // An amount rather than a count: set smaller.
  compact?: boolean
  className?: string
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1 glass rounded-2xl p-4', className)}>
      <span className="text-small text-ink-mid">{label}</span>
      <span
        className={cn('font-semibold tracking-[-0.02em] leading-tight tabular-nums', compact ? 'text-xl wide:text-h1' : 'text-display-md', attention ? 'text-danger' : 'text-ink')}
      >
        {value}
      </span>
      {(detail || change) && (
        <span className="flex flex-wrap items-baseline gap-x-2 text-small text-ink-mid">
          {change && <span className={cn('font-medium', CHANGE_TONE[change.tone])}>{change.text}</span>}
          {detail}
        </span>
      )}
      {trend && <Sparkline values={trend} label={`${label}: trend`} className="mt-1" />}
    </div>
  )
}

// Metrics in a grid: two per row on a phone, three or four on desktop.
export function MetricGroup({ title, columns = 3, children }: { title?: string; columns?: 3 | 4; children: ReactNode }) {
  return (
    <section className="grid gap-2" aria-label={title}>
      {title && <h2 className="m-0 text-body font-semibold text-ink">{title}</h2>}
      <div className={cn('grid grid-cols-2 gap-3', columns === 4 ? 'wide:grid-cols-4' : 'wide:grid-cols-3')}>{children}</div>
    </section>
  )
}
