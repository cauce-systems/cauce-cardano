import type { ReactNode } from 'react'
import { cn } from './lib/cn'

// Text stays in ink (status colors on their wash fail AA at small sizes); the
// color lives in the dot, the redundant signal, since the text already says it.
const TONES = {
  ok: { wash: 'bg-ok-wash', dot: 'before:bg-ok' },
  warn: { wash: 'bg-warn-wash', dot: 'before:bg-warn' },
  info: { wash: 'bg-info-wash', dot: 'before:bg-info' },
  off: { wash: 'bg-rule', dot: 'before:bg-ink-mid' },
  danger: { wash: 'bg-danger-wash', dot: 'before:bg-danger' },
} as const

export type BadgeTone = keyof typeof TONES

export function Badge({ tone, children, className }: { tone: BadgeTone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex min-h-[22px] items-center gap-1.5 rounded-pill px-2 py-[3px] text-label leading-none font-semibold whitespace-nowrap text-ink',
        "before:size-1.5 before:flex-none before:rounded-full before:content-['']",
        TONES[tone].wash,
        TONES[tone].dot,
        className,
      )}
    >
      {children}
    </span>
  )
}
