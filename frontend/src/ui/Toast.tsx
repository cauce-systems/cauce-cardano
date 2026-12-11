import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import * as RadixToast from '@radix-ui/react-toast'
import { Button } from './Button'
import { CloseIcon, ErrorIcon, InfoIcon, SuccessIcon, WarningIcon } from './icons'

// What just happened, bottom center (DESIGN.md, Messages). Four tones, two
// behaviors:
//
//   success, info  — a small event that leaves after 5 seconds ("Deposit
//                    submitted", "Address copied"). One at a time: a new one
//                    replaces the last.
//   warning, error — stay until someone closes them: an error nobody saw is
//                    worse than none. They stack, up to three; an identical
//                    one isn't repeated. Errors interrupt the screen reader.
//
// A question is never a toast (that's a ConfirmModal). Radix handles pausing on
// hover, focus and window blur, Esc, and swipe-down on touch.

export type ToastData = {
  // Short, past tense, no celebration: "Deposited", not "Success!!".
  title: string
  description?: string
  tone?: 'success' | 'info' | 'warning' | 'error'
  // One tap, with a verb ("View", "Retry"). Using it closes the toast.
  action?: { label: string; onClick: () => void }
}

type Api = {
  show: (toast: ToastData) => number
  dismiss: (id?: number) => void
}

const Context = createContext<Api | null>(null)
let next = 0

type Item = ToastData & { id: number; open: boolean }
const persists = (t: Pick<ToastData, 'tone'>) => t.tone === 'warning' || t.tone === 'error'
const MAX_PERSISTENT = 3

// One per app, near the root, so a toast survives navigation.
export function ToastProvider({ children, duration = 5000 }: { children: ReactNode; duration?: number }) {
  const [toasts, setToasts] = useState<Item[]>([])
  const show = useCallback((data: ToastData) => {
    const id = ++next
    setToasts((ts) => {
      const alive = ts.filter((t) => t.open && persists(t))
      const keep = persists(data)
        ? alive.filter((t) => !(t.title === data.title && t.description === data.description)).slice(-(MAX_PERSISTENT - 1))
        : alive
      return [...keep, { ...data, id, open: true }]
    })
    return id
  }, [])
  const dismiss = useCallback(
    (id?: number) => setToasts((ts) => ts.map((t) => (id === undefined || t.id === id ? { ...t, open: false } : t))),
    [],
  )
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss])

  return (
    <Context.Provider value={api}>
      <RadixToast.Provider duration={duration} swipeDirection="down" label="Notifications">
        {children}
        {toasts.map((t) => (
          <ToastItem key={t.id} {...t} onOpenChange={(o) => !o && dismiss(t.id)} />
        ))}
        <RadixToast.Viewport
          label="Notifications ({hotkey})"
          className="fixed bottom-[calc(1.5rem+var(--toast-offset,0px))] left-1/2 z-[70] m-0 grid w-[min(480px,calc(100vw-32px))] -translate-x-1/2 list-none gap-2 p-0 outline-none"
        />
      </RadixToast.Provider>
    </Context.Provider>
  )
}

const TONES = {
  success: { Icon: SuccessIcon, color: 'text-ok', border: 'border-ok' },
  info: { Icon: InfoIcon, color: 'text-accent', border: 'border-accent' },
  warning: { Icon: WarningIcon, color: 'text-warn-ink', border: 'border-warn' },
  error: { Icon: ErrorIcon, color: 'text-danger', border: 'border-danger' },
} as const

function ToastItem({
  title,
  description,
  tone = 'success',
  action,
  open,
  onOpenChange,
}: ToastData & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { Icon, color, border } = TONES[tone]
  return (
    <RadixToast.Root
      type={tone === 'error' ? 'foreground' : 'background'}
      duration={persists({ tone }) ? Infinity : undefined}
      open={open}
      onOpenChange={onOpenChange}
      className={`flex items-center gap-3 rounded-lg border-l-[3px] bg-surface py-3 pr-2 pl-4 shadow-menu ${border} data-[state=open]:animate-rise-in data-[state=closed]:animate-rise-out data-[swipe=move]:translate-y-[var(--radix-toast-swipe-move-y)] data-[swipe=cancel]:translate-y-0 data-[swipe=cancel]:transition-[translate] data-[swipe=end]:animate-rise-out`}
    >
      <span className={color}>
        <Icon />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <RadixToast.Title className="text-body font-semibold text-ink">{title}</RadixToast.Title>
        {description && <RadixToast.Description className="text-small text-ink-mid">{description}</RadixToast.Description>}
      </div>
      {action && (
        <RadixToast.Action altText={action.label} asChild>
          <Button type="button" variant="link" onClick={action.onClick}>
            {action.label}
          </Button>
        </RadixToast.Action>
      )}
      <RadixToast.Close
        aria-label="Dismiss"
        className="inline-flex size-8 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-ink-mid hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        <CloseIcon />
      </RadixToast.Close>
    </RadixToast.Root>
  )
}

// Throws without a ToastProvider above: a toast that never shows is a bug.
export function useToast(): Api {
  const api = useContext(Context)
  if (!api) throw new Error('useToast must be used inside a <ToastProvider>.')
  return api
}
