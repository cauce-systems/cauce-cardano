import { cn } from './lib/cn'

// Placeholder Cauce mark: three flows that converge into one channel ("cauce"
// is Spanish for a riverbed). Drawn in currentColor, so it follows the text
// color on light, dark and the graphite sidebar.
export function CauceMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn('flex-none', className)}
    >
      <rect width="32" height="32" rx="8" className="fill-accent" />
      <g stroke="white" strokeWidth="2.4" strokeLinecap="round" fill="none">
        <path d="M6 9.5c6 0 8.5 6.5 14.5 6.5H26" opacity=".55" />
        <path d="M6 16h20" />
        <path d="M6 22.5c6 0 8.5-6.5 14.5-6.5H26" opacity=".55" />
      </g>
    </svg>
  )
}

// Mark + wordmark. `showName=false` keeps just the mark (collapsed sidebar).
export function Logo({
  size = 'md',
  showName = true,
  className,
}: {
  size?: 'sm' | 'md'
  showName?: boolean
  className?: string
}) {
  return (
    <span className={cn('inline-flex items-center', size === 'sm' ? 'gap-2' : 'gap-2.5', className)}>
      <CauceMark size={size === 'sm' ? 26 : 32} />
      {showName && (
        <span
          aria-hidden="true"
          className={cn('leading-none font-semibold tracking-[-0.02em]', size === 'sm' ? 'text-[1.125rem]' : 'text-[1.375rem]')}
        >
          cauce
        </span>
      )}
      <span className="sr-only">Cauce</span>
    </span>
  )
}
