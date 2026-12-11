import * as RadixTabs from '@radix-ui/react-tabs'
import { cn } from './lib/cn'

export const Tabs = RadixTabs.Root

// 44px tabs, native horizontal scroll without a bar when they don't fit.
export const TabsList = ({ className, ...props }: RadixTabs.TabsListProps) => (
  <RadixTabs.List
    className={cn('mb-4 flex gap-6 overflow-x-auto border-b border-rule [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', className)}
    {...props}
  />
)
export const TabsTrigger = ({ className, ...props }: RadixTabs.TabsTriggerProps) => (
  <RadixTabs.Trigger
    className={cn(
      'min-h-11 flex-none cursor-pointer border-b-2 border-transparent bg-transparent px-1 text-body whitespace-nowrap text-ink-mid transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
      'data-[state=active]:border-accent data-[state=active]:font-semibold data-[state=active]:text-ink',
      className,
    )}
    {...props}
  />
)
export const TabsContent = RadixTabs.Content
