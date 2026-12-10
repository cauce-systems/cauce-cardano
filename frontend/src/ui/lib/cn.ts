import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// tailwind-merge doesn't know the custom tokens in tokens.css. Without this,
// "text-label text-accent-ink" (size + color) land in one conflict group and
// the size is dropped.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      shadow: ['subtle', 'raised', 'border', 'border-hover', 'focus', 'focus-danger', 'card', 'menu'],
      radius: ['pill'],
    },
    classGroups: {
      'font-size': ['text-display-xl', 'text-display-lg', 'text-display-md', 'text-h1', 'text-h2', 'text-body', 'text-small', 'text-label'],
      'text-color': [
        'text-ink', 'text-ink-mid', 'text-ink-soft', 'text-accent', 'text-accent-ink', 'text-on-accent',
        'text-chrome-ink', 'text-chrome-mid', 'text-ok', 'text-warn', 'text-warn-ink', 'text-danger', 'text-info', 'text-violet',
      ],
    },
  },
})

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
