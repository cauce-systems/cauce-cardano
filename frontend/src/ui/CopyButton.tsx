import { useEffect, useState } from 'react'
import { Button } from './Button'
import { IconButton } from './IconButton'
import { CheckIcon, CopyIcon } from './icons'

// Copies `value` to the clipboard. "Copied" goes in an aria-live region (an
// icon change alone isn't announced) and clears after 2 seconds. Without
// clipboard permission nothing happens: the value stays visible to copy.
// `showLabel` spells the action out, for when copying is what the block is for.
export function CopyButton({ value, label = 'Copy', showLabel = false }: { value: string; label?: string; showLabel?: boolean }) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(t)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      // the value is still on screen
    }
  }

  return (
    <>
      {showLabel ? (
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? 'Copied' : label}
        </Button>
      ) : (
        <IconButton variant="ghost" size="sm" aria-label={label} onClick={() => void copy()}>
          {copied ? <CheckIcon /> : <CopyIcon />}
        </IconButton>
      )}
      <span role="status" className="sr-only">
        {copied ? 'Copied' : ''}
      </span>
    </>
  )
}
