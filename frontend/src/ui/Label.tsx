import type { LabelHTMLAttributes } from 'react'
import { cn } from './lib/cn'

// Field labels in regular grey text; uppercase is kept for table headers and
// badges. `required` adds a red * as CSS content, outside the label text.
export function Label({ className, required = false, ...props }: LabelHTMLAttributes<HTMLLabelElement> & { required?: boolean }) {
  return (
    <label
      className={cn('mb-1.5 block text-small text-ink-mid', required && "after:ml-0.5 after:text-danger after:content-['*']", className)}
      {...props}
    />
  )
}
