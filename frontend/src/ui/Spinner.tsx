import { cn } from './lib/cn'

// A 2px ring in currentColor with a clear end, 700ms. Inherits text color:
// on-accent inside a primary button; set it with className when standalone.
export function Spinner({ size = 'sm', className }: { size?: 'sm' | 'md'; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block flex-none animate-spinner rounded-full border-2 border-current border-e-transparent',
        size === 'sm' ? 'size-4' : 'size-6',
        className,
      )}
    />
  )
}
