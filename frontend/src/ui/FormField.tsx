import { cloneElement, isValidElement, type ReactNode } from 'react'
import { Label } from './Label'

type ControlAria = { 'aria-describedby'?: string; 'aria-invalid'?: boolean; 'aria-required'?: boolean }

// A labelled control with its hint or error underneath. The message is tied to
// the control (aria-describedby), so a screen reader rereads it on refocus.
export function FormField({
  label,
  htmlFor,
  error,
  hint,
  labelExtra,
  required = false,
  children,
}: {
  label: string
  htmlFor: string
  error?: string
  hint?: string
  // Something on the right of the label row, e.g. a "Max" link.
  labelExtra?: ReactNode
  required?: boolean
  children: ReactNode
}) {
  const messageId = error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined
  const control = isValidElement<ControlAria>(children)
    ? cloneElement(children, {
        'aria-describedby': [children.props['aria-describedby'], messageId].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : children.props['aria-invalid'],
        'aria-required': required ? true : children.props['aria-required'],
      })
    : children
  return (
    <div className="group/field" data-error={error ? '' : undefined}>
      {labelExtra ? (
        <div className="mb-1.5 flex items-baseline justify-between gap-3">
          <Label htmlFor={htmlFor} className="mb-0" required={required}>
            {label}
          </Label>
          {labelExtra}
        </div>
      ) : (
        <Label htmlFor={htmlFor} required={required}>
          {label}
        </Label>
      )}
      {control}
      {hint && !error && (
        <p id={`${htmlFor}-hint`} className="mt-1 text-small text-ink-mid">
          {hint}
        </p>
      )}
      {error && (
        <span id={`${htmlFor}-error`} role="alert" className="mt-1 flex items-start gap-1 text-small text-danger">
          {error}
        </span>
      )}
    </div>
  )
}
