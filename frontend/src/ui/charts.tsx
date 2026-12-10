import { useState, type ReactNode } from 'react'
import { cn } from './lib/cn'

// Charts in SVG and HTML with the system tokens, no library. One tone with
// emphasis (what matters in the accent, context in grey), thin bars (up to
// 24px, 4px rounded top), axes and grid as hairlines, and values in text,
// never only in color. Each mark has a tooltip on hover or focus and its value
// in its accessible name.

export type Column = { label: string; value: number; highlight?: boolean }

const PLOT_HEIGHT = 120

// A label over an edge column leans inward so it stays inside the chart.
const edge = (i: number, n: number) => (i < n * 0.15 ? 'left-0' : i > n * 0.85 ? 'right-0' : 'left-1/2 -translate-x-1/2')

// Columns per period. The highlighted one (today) is accent, the rest grey.
// The largest and the highlighted carry their number on top.
export function ColumnChart({
  title,
  data,
  format,
  className,
}: {
  title: string
  data: readonly Column[]
  format: (n: number) => string
  className?: string
}) {
  const [active, setActive] = useState<number | null>(null)
  const max = Math.max(1, ...data.map((d) => d.value))
  const width = 100 / Math.max(1, data.length)
  const largest = data.reduce((m, d, i) => (d.value > data[m]!.value ? i : m), 0)
  return (
    <figure className={cn('m-0 grid gap-2', className)} aria-label={title}>
      <div className="relative" style={{ height: PLOT_HEIGHT + 20 }}>
        <div aria-hidden="true" className="absolute inset-x-0 border-t border-rule" style={{ top: 20 + PLOT_HEIGHT / 2 }} />
        <div aria-hidden="true" className="absolute inset-x-0 border-t border-rule-strong" style={{ top: 20 + PLOT_HEIGHT }} />
        <ul className="absolute inset-x-0 top-0 bottom-0 m-0 flex list-none items-end p-0">
          {data.map((d, i) => {
            const h = d.value > 0 ? Math.max(4, (d.value / max) * PLOT_HEIGHT) : 0
            const labelled = d.highlight || i === largest
            return (
              <li key={d.label} className="relative flex h-full justify-center" style={{ width: `${width}%` }}>
                <button
                  type="button"
                  aria-label={`${d.label}: ${format(d.value)}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className="group flex h-full w-full cursor-default items-end justify-center bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span
                    className={cn(
                      'block w-[min(24px,70%)] rounded-t-[4px] transition-colors duration-[160ms]',
                      d.highlight ? 'bg-accent' : active === i ? 'bg-ink-mid' : 'bg-rule-strong',
                    )}
                    style={{ height: h }}
                  />
                </button>
                {labelled && d.value > 0 && (
                  <span
                    aria-hidden="true"
                    className={cn('pointer-events-none absolute text-small font-medium whitespace-nowrap text-ink', edge(i, data.length))}
                    style={{ bottom: h + 4 }}
                  >
                    {format(d.value)}
                  </span>
                )}
                {active === i && (
                  <span
                    role="tooltip"
                    className={cn(
                      'pointer-events-none absolute z-10 animate-menu-in rounded-md bg-ink px-2 py-1 text-small whitespace-nowrap text-surface shadow-menu',
                      edge(i, data.length),
                    )}
                    style={{ bottom: h + 8 }}
                  >
                    {d.label} · {format(d.value)}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      </div>
      <div aria-hidden="true" className="flex justify-between text-small text-ink-mid">
        <span>{data[0]?.label}</span>
        <span>{data[Math.floor(data.length / 2)]?.label}</span>
        <span>{data.at(-1)?.label}</span>
      </div>
    </figure>
  )
}

export type Bar = { label: string; value: number; detail?: ReactNode }

// Horizontal bars, largest first, one tone: for comparing parts. Value in text
// at the end, label on the left.
export function RankedBars({ title, data, format }: { title: string; data: readonly Bar[]; format: (n: number) => string }) {
  const sorted = [...data].sort((a, b) => b.value - a.value)
  const max = Math.max(1, ...sorted.map((d) => d.value))
  return (
    <ul className="m-0 grid list-none gap-3 p-0" aria-label={title}>
      {sorted.map((d) => (
        <li key={d.label} className="grid gap-1" aria-label={`${d.label}: ${format(d.value)}`}>
          <div className="flex items-baseline justify-between gap-2 text-small">
            <span className="truncate text-ink">{d.label}</span>
            <span className="font-medium whitespace-nowrap text-ink tabular-nums">{format(d.value)}</span>
          </div>
          <div aria-hidden="true" className="h-2 w-full rounded-full bg-surface-alt">
            <div className="h-2 rounded-full bg-accent" style={{ width: `${(d.value / max) * 100}%` }} />
          </div>
          {d.detail && <span className="text-small text-ink-mid">{d.detail}</span>}
        </li>
      ))}
    </ul>
  )
}

// A metric's trend line: 2px, a washed area and the last point marked. No
// axes: the number says how much, the line says which way.
export function Sparkline({ values, label, className }: { values: readonly number[]; label: string; className?: string }) {
  if (values.length < 2) return null
  const max = Math.max(...values)
  const min = Math.min(...values)
  const range = max - min || 1
  const W = 100
  const H = 28
  const points = values.map((v, i) => [(i / (values.length - 1)) * W, H - 3 - ((v - min) / range) * (H - 6)] as const)
  const line = points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
  const [lx, ly] = points.at(-1)!
  // The dot is HTML over the SVG: the SVG stretches, so a circle inside would turn oval.
  return (
    <div className={cn('relative h-7 w-full', className)}>
      <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
        <path d={`${line} L${W},${H} L0,${H} Z`} className="fill-accent/10" />
        <path d={line} className="fill-none stroke-accent" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <span
        aria-hidden="true"
        className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-surface"
        style={{ left: `${lx}%`, top: `${(ly / H) * 100}%` }}
      />
    </div>
  )
}
