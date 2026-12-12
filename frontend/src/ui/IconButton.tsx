import type { ButtonHTMLAttributes } from 'react'
import { cn } from './lib/cn'

// `aria-label` is required: an icon alone tells a screen reader nothing. It
// names the action and what it affects, and doubles as the tooltip.
export function IconButton({
  variant = 'outline',
  size = 'md',
  className,
  children,
  title,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  'aria-label': string
  variant?: 'outline' | 'ghost'
  size?: 'sm' | 'md'
}) {
  return (
    <button
      type="button"
      title={title ?? props['aria-label']}
      className={cn(
        'inline-flex flex-none cursor-pointer items-center justify-center text-ink-mid transition-[background-color,color,box-shadow,scale] duration-300 ease-settle',
        'hover:bg-hover hover:text-ink active:scale-[.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:text-ink-soft disabled:hover:bg-transparent',
        variant === 'outline' && 'size-10 rounded-md bg-surface shadow-border hover:shadow-border-hover',
        variant === 'ghost' && 'size-9 rounded-sm bg-transparent',
        size === 'sm' && 'size-8 rounded-md',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  )
}
