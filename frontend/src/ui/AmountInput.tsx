import type { InputHTMLAttributes } from 'react'
import { Input } from './Input'
import { cn } from './lib/cn'

// An amount with its unit inside the same field (100 | ADA): number and unit
// read as one value. The id goes to the number, for the <label>.
export function AmountInput({
  unit,
  className,
  ...props
}: { unit: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'prefix'>) {
  return (
    <div
      className={cn(
        'flex min-h-11 w-full items-stretch rounded-md border border-rule-strong bg-surface/50 backdrop-blur-md transition-[border-color,box-shadow]',
        'hover:border-ink-soft focus-within:border-accent focus-within:shadow-focus',
        'has-[[aria-invalid=true]]:border-danger has-[[aria-invalid=true]]:focus-within:shadow-focus-danger',
        className,
      )}
    >
      <Input
        inputMode="decimal"
        className="min-h-0 flex-1 rounded-r-none border-0 bg-transparent tabular-nums shadow-none hover:border-0 focus:shadow-none aria-invalid:border-0 group-data-[error]/field:border-0"
        {...props}
      />
      <span className="flex flex-none items-center pr-4 pl-2 text-small font-semibold text-ink-mid">{unit}</span>
    </div>
  )
}
