import type { ButtonHTMLAttributes } from 'react'
import { cn } from './lib/cn'
import { Spinner } from './Spinner'

type Variant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'link' | 'danger'
type Size = 'sm' | 'md' | 'lg'

// Button styles as a function, so a link that must look like a button
// (navigation, not an action) can use them without nesting a <button>.
export function buttonStyles({
  variant = 'primary',
  size = 'md',
  className,
}: { variant?: Variant; size?: Size; className?: string } = {}) {
  return cn(
    'inline-flex cursor-pointer items-center justify-center gap-2 font-semibold [&_svg]:flex-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
    variant !== 'link' && 'rounded-md',
    variant !== 'link' && size === 'sm' && 'min-h-9 px-3 text-small',
    variant !== 'link' && size === 'md' && 'min-h-11 px-4 text-body',
    variant !== 'link' && size === 'lg' && 'min-h-12 px-5 text-body',
    'transition-[scale,box-shadow,background-color] duration-300 ease-settle active:scale-[.98] disabled:cursor-not-allowed disabled:active:scale-100',
    variant === 'primary' &&
      'bg-accent text-on-accent hover:bg-accent-ink hover:shadow-raised disabled:bg-rule-strong disabled:text-ink-soft disabled:shadow-none',
    variant === 'secondary' &&
      'bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-bg-hover hover:shadow-raised disabled:bg-rule-strong disabled:text-ink-soft disabled:shadow-none',
    variant === 'ghost' && 'bg-transparent text-ink hover:bg-hover disabled:text-ink-soft',
    variant === 'link' &&
      'text-small font-semibold text-accent active:scale-100 hover:text-accent-ink hover:underline hover:underline-offset-[3px] disabled:text-ink-soft',
    variant === 'outline' &&
      'bg-surface/40 text-ink shadow-border backdrop-blur-md hover:bg-surface/70 hover:shadow-border-hover disabled:text-ink-soft disabled:shadow-border',
    // Destructive actions: an outline in red, not a filled button. It reads as
    // danger without shouting, and it always asks first (ConfirmModal).
    variant === 'danger' &&
      'bg-surface/40 text-danger shadow-border backdrop-blur-md hover:bg-danger-wash hover:shadow-border-hover disabled:text-ink-soft disabled:shadow-border',
    className,
  )
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  loadingText,
  disabled,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant
  size?: Size
  // While waiting on a response: spinner + loadingText (or the children),
  // aria-busy and truly disabled, so it can't submit twice.
  loading?: boolean
  loadingText?: string
}) {
  return (
    <button
      className={buttonStyles({ variant, size, className: cn(loading && 'cursor-progress disabled:cursor-progress', className) })}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      {...props}
    >
      {loading && <Spinner />}
      {loading && loadingText ? loadingText : children}
    </button>
  )
}
