import { cn } from './lib/cn'

// A group of buttons with the chosen one raised (aria-pressed). A button
// group, not a radiogroup: no arrow keys, each is a tab stop.
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  size = 'md',
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  label: string
  size?: 'md' | 'sm'
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex w-fit gap-0.5 rounded-md bg-ink/5 p-[3px] shadow-border">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'cursor-pointer rounded-sm text-small whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
            size === 'sm' ? 'min-h-8 px-2.5' : 'min-h-10 px-3',
            o.value === value ? 'bg-surface/70 font-semibold text-ink shadow-border backdrop-blur-md' : 'text-ink-mid hover:bg-surface/40 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
