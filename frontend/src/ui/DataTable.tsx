import type { ReactNode } from 'react'
import { cn } from './lib/cn'
import { SortIcon } from './icons'

export type TableColumn<Row> = {
  key: string
  header: string
  // num: right-aligned with tabular figures (amounts, counts).
  num?: boolean
  width?: number
  render: (row: Row) => ReactNode
  // The value it sorts by; without it the column doesn't sort.
  sortValue?: (row: Row) => string | number
}

export type Sort = { key: string; dir: 'ascending' | 'descending' } | null

// A sorted copy of the rows (as they are without a sort).
export function sortRows<Row>(rows: readonly Row[], columns: readonly TableColumn<Row>[], sort: Sort): Row[] {
  const sv = columns.find((c) => c.key === sort?.key)?.sortValue
  if (!sort || !sv) return [...rows]
  const factor = sort.dir === 'ascending' ? 1 : -1
  return [...rows].sort((a, b) => {
    const x = sv(a)
    const y = sv(b)
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * factor
  })
}

// Clicking a header: ascending, then descending.
export function nextSort(sort: Sort, key: string): Sort {
  return sort?.key === key ? { key, dir: sort.dir === 'ascending' ? 'descending' : 'ascending' } : { key, dir: 'ascending' }
}

// Fixed table layout with explicit widths, so columns don't jump when sorting.
// Each sortable header is a native <button>, with aria-sort on the <th>.
// Presentational: it gets rows already sorted (sortRows / nextSort).
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  label,
  sort = null,
  onSortChange,
  minWidth = 560,
  embedded = false,
}: {
  columns: readonly TableColumn<Row>[]
  rows: readonly Row[]
  rowKey: (row: Row) => string
  label: string
  sort?: Sort
  onSortChange?: (sort: Sort) => void
  // Below this width the table scrolls inside its card instead of squeezing.
  minWidth?: number
  // Inside a Card that already draws the surface: no container of its own.
  embedded?: boolean
}) {
  return (
    <div className={cn('overflow-x-auto', !embedded && 'rounded-lg bg-surface shadow-card', embedded && '-mx-5')}>
      <table aria-label={label} style={{ minWidth }} className="w-full table-fixed border-collapse text-small">
        <colgroup>
          {columns.map((c) => (
            <col key={c.key} style={c.width ? { width: c.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((c) => {
              const ariaSort = sort?.key === c.key ? sort.dir : 'none'
              return (
                <th
                  key={c.key}
                  aria-sort={c.sortValue ? ariaSort : undefined}
                  className="border-b border-rule bg-surface-alt p-0 text-start text-label font-semibold tracking-[.04em] whitespace-nowrap text-ink-mid uppercase"
                >
                  {c.sortValue ? (
                    <button
                      type="button"
                      onClick={() => onSortChange?.(nextSort(sort, c.key))}
                      className={cn(
                        'flex min-h-11 w-full cursor-pointer items-center gap-1 px-5 py-3 uppercase transition-colors hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                        c.num && 'justify-end',
                      )}
                    >
                      {c.header}
                      <span
                        className={cn(
                          'flex-none transition-[opacity,rotate]',
                          ariaSort === 'none' ? 'opacity-35' : 'text-accent',
                          ariaSort === 'descending' && 'rotate-180',
                        )}
                      >
                        <SortIcon />
                      </span>
                    </button>
                  ) : (
                    <span className={cn('flex min-h-11 items-center px-5 py-3', c.num && 'justify-end')}>{c.header}</span>
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="transition-colors hover:bg-hover/60 [&:last-child>td]:border-b-0">
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={cn('overflow-hidden border-b border-rule px-5 py-3 text-ellipsis whitespace-nowrap', c.num && 'text-end tabular-nums')}
                >
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
