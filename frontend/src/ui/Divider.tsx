import { cn } from './lib/cn'

// Without a label: a plain rule. With one (e.g. "or"): small caps between lines.
export function Divider({ className, label }: { className?: string; label?: string }) {
  if (!label) return <hr className={cn('border-t border-rule', className)} />
  return (
    <div
      role="separator"
      className={cn(
        "flex items-center gap-3 text-label tracking-[.06em] text-ink-mid uppercase before:h-px before:flex-1 before:bg-rule before:content-[''] after:h-px after:flex-1 after:bg-rule after:content-['']",
        className,
      )}
    >
      {label}
    </div>
  )
}
