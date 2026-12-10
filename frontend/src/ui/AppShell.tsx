import type { ComponentType, ReactNode } from 'react'
import { cn } from './lib/cn'
import { Logo } from './Logo'

export type NavItem = {
  href: string
  label: string
  icon: ComponentType<{ size?: number }>
}

// The app frame: a graphite sidebar (dark in both themes, so navigation reads
// apart from content) and the content area. On a phone the sidebar becomes a
// top bar with the same items as a row of tabs.
export function AppShell({
  nav,
  current,
  status,
  footer,
  children,
}: {
  nav: readonly NavItem[]
  current: string
  // Always visible: next to the logo on a phone, at the bottom of the sidebar on desktop.
  status?: ReactNode
  // Extra detail under the status, desktop only.
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex min-h-dvh flex-col wide:flex-row">
      <aside className="flex flex-none flex-col bg-chrome text-chrome-ink wide:sticky wide:top-0 wide:h-dvh wide:w-60">
        <div className="flex min-h-14 items-center justify-between gap-3 px-5 wide:min-h-16">
          <Logo size="sm" />
          {status && <div className="wide:hidden">{status}</div>}
        </div>
        <nav aria-label="Main" className="flex gap-1 overflow-x-auto px-3 pb-2 wide:flex-1 wide:flex-col wide:overflow-visible wide:pt-2">
          {nav.map((item) => {
            const active = item.href === current
            const Icon = item.icon
            return (
              <a
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-10 flex-none items-center gap-3 rounded-md px-3 text-small font-medium no-underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  active ? 'bg-chrome-active text-chrome-ink' : 'text-chrome-mid hover:bg-chrome-hover hover:text-chrome-ink',
                )}
              >
                <Icon size={18} />
                {item.label}
              </a>
            )
          })}
        </nav>
        {(status || footer) && (
          <div className="hidden gap-1 border-t border-chrome-rule p-4 text-small text-chrome-mid wide:grid">
            {status}
            {footer}
          </div>
        )}
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  )
}
