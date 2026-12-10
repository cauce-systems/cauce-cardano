import { useRef, type ReactNode } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { CloseIcon } from './icons'

// A short task over the screen (enter a deposit amount). Centered on desktop;
// on a phone it rises from the bottom as a sheet, closer to the thumb.
// `footer` holds the actions: equal-width buttons across the modal.
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  size?: 'md' | 'lg'
  onCloseAutoFocus?: (event: Event) => void
}) {
  const previous = useRef<HTMLElement | null>(null)
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-scrim animate-scrim-in data-[state=closed]:animate-scrim-out motion-reduce:animate-none" />
        <RadixDialog.Content
          {...(description ? {} : { 'aria-describedby': undefined })}
          // Focus starts on the first field, not the header X. With no
          // fields: the first control in the body, else the first footer
          // button (Cancel), which does nothing.
          onOpenAutoFocus={(e) => {
            previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            const content = e.currentTarget as HTMLElement
            const initial =
              content.querySelector<HTMLElement>('[data-autofocus]') ??
              content.querySelector<HTMLElement>('input:not([type=hidden]):not([disabled]), textarea, select') ??
              content.querySelector<HTMLElement>('[data-modal-body] button:not([disabled]), [data-modal-body] [href]') ??
              content.querySelector<HTMLElement>('footer button:not([disabled])')
            if (initial) {
              e.preventDefault()
              initial.focus()
            }
          }}
          // Opened from state (no Trigger), Radix doesn't know where focus
          // came from: return it by hand.
          onCloseAutoFocus={(e) => {
            onCloseAutoFocus?.(e)
            if (e.defaultPrevented) return
            if (!previous.current?.isConnected) return
            e.preventDefault()
            previous.current.focus()
          }}
          className={`fixed inset-x-0 bottom-0 z-50 grid max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] rounded-t-2xl bg-surface pb-[env(safe-area-inset-bottom,0px)] shadow-menu animate-sheet-in data-[state=closed]:animate-sheet-out motion-reduce:animate-none focus:outline-none wide:inset-x-auto wide:top-1/2 wide:bottom-auto wide:left-1/2 ${size === 'lg' ? 'wide:w-[640px]' : 'wide:w-[480px]'} wide:-translate-x-1/2 wide:-translate-y-1/2 wide:rounded-xl wide:animate-dialog-in wide:data-[state=closed]:animate-dialog-out motion-reduce:wide:animate-none`}
        >
          <header className="flex items-start justify-between gap-3 px-6 pt-6 pb-2">
            <div className="grid gap-1">
              <RadixDialog.Title className="m-0 text-h2 font-semibold">{title}</RadixDialog.Title>
              {description && <RadixDialog.Description className="m-0 text-small text-ink-mid">{description}</RadixDialog.Description>}
            </div>
            <RadixDialog.Close asChild>
              <button
                type="button"
                aria-label="Close"
                className="-mt-1 -mr-2 inline-flex size-10 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-ink-mid hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
              >
                <CloseIcon />
              </button>
            </RadixDialog.Close>
          </header>
          <div data-modal-body="" className={`overflow-y-auto px-6 ${children ? 'py-4' : 'py-1'}`}>
            {children}
          </div>
          {footer && <footer className="flex gap-2 border-t border-rule px-6 py-4 [&>*]:flex-1">{footer}</footer>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
