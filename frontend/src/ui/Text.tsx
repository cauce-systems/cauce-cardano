import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from './lib/cn'

type As = 'p' | 'span' | 'h1' | 'h2' | 'h3'
type Variant = 'display-xl' | 'display-lg' | 'h1' | 'h2' | 'body' | 'small' | 'label'
type Tone = 'ink' | 'ink-mid' | 'ink-soft' | 'accent-ink' | 'danger' | 'ok' | 'warn'
type Weight = 'medium' | 'semibold' | 'bold'

const VARIANT: Record<Variant, string> = {
  'display-xl': 'text-display-xl', 'display-lg': 'text-display-lg', h1: 'text-h1', h2: 'text-h2',
  body: 'text-body', small: 'text-small', label: 'text-label',
}
const TONE: Record<Tone, string> = {
  ink: 'text-ink', 'ink-mid': 'text-ink-mid', 'ink-soft': 'text-ink-soft', 'accent-ink': 'text-accent-ink',
  danger: 'text-danger', ok: 'text-ok', warn: 'text-warn-ink',
}
const WEIGHT: Record<Weight, string> = { medium: 'font-medium', semibold: 'font-semibold', bold: 'font-bold' }

export function Text({
  as = 'p',
  variant = 'body',
  tone = 'ink',
  weight,
  className,
  children,
  ...props
}: { as?: As; variant?: Variant; tone?: Tone; weight?: Weight; children?: ReactNode } & HTMLAttributes<HTMLElement>) {
  const Tag = as
  return (
    <Tag className={cn(VARIANT[variant], TONE[tone], weight && WEIGHT[weight], className)} {...props}>
      {children}
    </Tag>
  )
}
