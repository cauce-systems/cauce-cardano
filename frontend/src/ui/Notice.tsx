import type { ReactNode } from 'react'
import { cn } from './lib/cn'
import { CloseIcon, ErrorIcon, InfoIcon, SuccessIcon, WarningIcon } from './icons'

type Tone = 'success' | 'info' | 'warning' | 'error'

const TONES: Record<Tone, { box: string; icon: string; Icon: typeof InfoIcon }> = {
  success: { box: 'bg-ok-wash', icon: 'text-ok', Icon: SuccessIcon },
  info: { box: 'bg-accent-wash', icon: 'text-accent', Icon: InfoIcon },
  warning: { box: 'bg-warn-wash', icon: 'text-warn-ink', Icon: WarningIcon },
  error: { box: 'bg-danger-wash', icon: 'text-danger', Icon: ErrorIcon },
}

// An in-flow message at the width of its section that stays until it is
// resolved or dismissed (DESIGN.md, Messages): "Deposit failed", "The pool is
// busy". A small event that goes away on its own is a Toast; a question, a
// ConfirmModal; a bad value, its field's error.
//
// Enters with rise-in (fade + 8px, no layout push); a success check pops. The
// icon repeats the tone so color isn't the only signal. Errors are announced
// at once (role="alert"); the rest politely.
export function Notice({
  tone = 'info',
  title,
  children,
  action,
  onClose,
  className,
}: {
  tone?: Tone
  title: string
  children?: ReactNode
  // A text button (variant="link") when there's something to do from here.
  action?: ReactNode
  // Without onClose there's no X: an error to resolve isn't hidden.
  onClose?: () => void
  className?: string
}) {
  const { box, icon, Icon } = TONES[tone]
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn('flex animate-rise-in items-start gap-3 rounded-2xl py-3 backdrop-blur-md pr-2 pl-4', box, className)}>
      <span className={cn('mt-px flex-none', icon, tone === 'success' && 'animate-pop-in')}>
        <Icon />
      </span>
      <div className="grid min-w-0 flex-1 gap-1">
        <p className="m-0 font-semibold text-ink">{title}</p>
        {children && <div className="text-small text-ink-mid">{children}</div>}
        {action && <div className="mt-1">{action}</div>}
      </div>
      {onClose && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onClose}
          className="-my-1 inline-flex size-8 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-ink-mid hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <CloseIcon />
        </button>
      )}
    </div>
  )
}
