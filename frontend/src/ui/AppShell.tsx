import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { cn } from './lib/cn'
import { FlowBackground } from './FlowBackground'
import { Logo } from './Logo'

export type NavItem = {
  href: string
  label: string
  icon: ComponentType<{ size?: number }>
}

// The app frame: a menu that floats at the top of every screen, at every
// width, and the content under it, over the slow current of FlowBackground. On a phone the links move into a full
// height panel behind a toggle.
export function AppShell({
  nav,
  current,
  status,
  footer,
  children,
}: {
  nav: readonly NavItem[]
  current: string
  // Always visible, on the right of the menu.
  status?: ReactNode
  footer?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const main = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)

  // A new screen starts at its top, with the menu closed. Focus goes to it, so
  // the keyboard doesn't stay on a link that is gone. Not on the first load.
  const shown = useRef(current)
  useEffect(() => {
    if (shown.current === current) return
    shown.current = current
    setOpen(false)
    window.scrollTo(0, 0)
    requestAnimationFrame(() => main.current?.focus({ preventScroll: true }))
  }, [current])

  // While the panel covers the page: Escape closes it, the page behind doesn't
  // scroll, and growing past the phone layout closes it.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      toggle.current?.focus()
    }
    const desktop = window.matchMedia('(min-width: 768px)')
    const onWide = () => desktop.matches && setOpen(false)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    desktop.addEventListener('change', onWide)
    return () => {
      document.body.style.overflow = overflow
      window.removeEventListener('keydown', onKey)
      desktop.removeEventListener('change', onWide)
    }
  }, [open])

  return (
    <div className="flex min-h-dvh flex-col">
      <FlowBackground />
      {/* Not a plain #main link: the hash is the route. */}
      <button
        type="button"
        hidden={open}
        onClick={() => main.current?.focus()}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2 focus:shadow-border"
      >
        Skip to content
      </button>

      <header className="sticky top-0 z-30 mx-auto w-full max-w-[1140px] px-4 pt-4 wide:px-8">
        <div className="relative z-10 flex min-h-14 w-full items-center justify-between gap-4 rounded-2xl bg-surface/80 px-3 shadow-border backdrop-blur-xl">
          <a
            href="#/"
            onClick={() => setOpen(false)}
            className="flex rounded-md p-1 text-ink no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Logo size="sm" />
          </a>
          <nav aria-label="Main" className="flex gap-1 narrow:hidden">
            {nav.map((item) => (
              <NavLink key={item.href} item={item} active={item.href === current} />
            ))}
          </nav>
          <div className="flex items-center gap-2">
            {status}
            <button
              ref={toggle}
              type="button"
              aria-expanded={open}
              aria-controls="menu-panel"
              aria-label={open ? 'Close menu' : 'Open menu'}
              onClick={() => setOpen((o) => !o)}
              className="relative size-11 cursor-pointer rounded-md text-ink transition-colors duration-300 ease-settle hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent wide:hidden"
            >
              <span className={cn(LINE, open ? 'rotate-45' : '-translate-y-1')} />
              <span className={cn(LINE, open ? '-rotate-45' : 'translate-y-1')} />
            </button>
          </div>
        </div>

        {open && (
          <nav
            id="menu-panel"
            aria-label="Main"
            className="fixed inset-0 grid content-start gap-2 overflow-y-auto bg-ground/95 px-4 pt-24 pb-8 backdrop-blur-xl wide:hidden"
          >
            {nav.map((item) => (
              <NavLink key={item.href} item={item} active={item.href === current} large onClick={() => setOpen(false)} />
            ))}
          </nav>
        )}
      </header>

      <main ref={main} tabIndex={-1} inert={open} className="flex min-w-0 flex-1 flex-col outline-none">
        {children}
      </main>
      {footer && (
        <footer inert={open} className="mx-auto w-full max-w-[1140px] px-4 py-8 wide:px-8">
          {footer}
        </footer>
      )}
    </div>
  )
}

const LINE =
  'absolute top-1/2 left-1/2 -mt-px -ml-2.5 h-0.5 w-5 rounded-full bg-current transition-transform duration-500 ease-settle'

function NavLink({
  item,
  active,
  large = false,
  onClick,
}: {
  item: NavItem
  active: boolean
  // In the phone panel.
  large?: boolean
  onClick?: () => void
}) {
  const Icon = item.icon
  return (
    <a
      href={item.href}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex flex-none items-center rounded-md no-underline transition-colors duration-300 ease-settle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:translate-y-px',
        large ? 'title-1 min-h-12 gap-3 px-3' : 'title-4 min-h-10 gap-2 px-3',
        active ? 'bg-accent-wash text-accent-ink' : 'text-ink-mid hover:bg-hover hover:text-ink',
      )}
    >
      {large && <Icon size={24} />}
      {item.label}
    </a>
  )
}
