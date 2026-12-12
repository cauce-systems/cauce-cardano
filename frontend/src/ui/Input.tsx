import type { InputHTMLAttributes, Ref } from 'react'
import { cn } from './lib/cn'

// 16px minimum: below that, iOS Safari zooms the page on focus. Hover darkens
// the border; focus turns it accent with a hugging halo. Errors come from the
// FormField (data-error) or aria-invalid. Browser autocomplete is off by
// default; turn it on with autoComplete.
export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return (
    <input
      autoComplete="off"
      className={cn(
        'min-h-11 w-full rounded-md border border-rule-strong bg-surface/50 px-4 backdrop-blur-md text-[length:max(var(--text-body),16px)] text-ink placeholder:text-ink-soft',
        'transition-[border-color,box-shadow] hover:border-ink-soft',
        'focus:border-accent focus:shadow-focus focus:outline-hidden',
        'aria-invalid:border-danger aria-invalid:hover:border-danger aria-invalid:focus:shadow-focus-danger',
        'group-data-[error]/field:border-danger group-data-[error]/field:hover:border-danger group-data-[error]/field:focus:shadow-focus-danger',
        className,
      )}
      {...props}
    />
  )
}
