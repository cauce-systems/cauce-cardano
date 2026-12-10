import { useState, type ReactNode } from 'react'
import { Button } from './Button'
import { Modal } from './Modal'
import { Notice } from './Notice'

// A question before a decision that can't be undone (DESIGN.md, Messages). It
// is a Modal like any other: title, description, Cancel and the action.
//
// - `title` is the question naming what's affected ("Redeem 120 shares?"), not
//   "Are you sure?"; `confirmLabel` repeats the verb ("Redeem").
// - Focus starts on Cancel: a stray Enter destroys nothing.
// - If `onConfirm` returns a promise, the button spins, nothing else can be
//   touched and the modal closes when it resolves. If it rejects, the error
//   stays inside, in a Notice. Only a DisplayableError's message is shown;
//   anything else ("Failed to fetch") gets the generic text.
// - `tone="neutral"` confirms something non-destructive; the button isn't red.
export class DisplayableError extends Error {}

const GENERIC = "That didn't go through. Try again in a moment."

export function ConfirmModal({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  error,
  onConfirm,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  // What happens and whether it can be undone, in a line or two.
  description?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'danger' | 'neutral'
  error?: string
  onConfirm: () => void | Promise<unknown>
  children?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | undefined>()
  const message = error ?? failure

  const change = (next: boolean) => {
    if (busy) return
    if (!next) setFailure(undefined)
    onOpenChange(next)
  }

  const confirm = () => {
    const result = onConfirm()
    if (!(result instanceof Promise)) {
      onOpenChange(false)
      return
    }
    setBusy(true)
    setFailure(undefined)
    result.then(
      () => {
        setBusy(false)
        onOpenChange(false)
      },
      (e: unknown) => {
        setBusy(false)
        setFailure(e instanceof DisplayableError && e.message ? e.message : GENERIC)
      },
    )
  }

  return (
    <Modal
      open={open}
      onOpenChange={change}
      title={title}
      description={description}
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} data-autofocus="" onClick={() => change(false)}>
            {cancelLabel}
          </Button>
          <Button type="button" variant={tone === 'danger' ? 'danger' : 'primary'} loading={busy} onClick={confirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {(message || children) && (
        <div className="grid gap-3">
          {children}
          {message && (
            <Notice tone="error" title="Couldn't complete">
              {message}
            </Notice>
          )}
        </div>
      )}
    </Modal>
  )
}
