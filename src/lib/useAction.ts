import { useCallback, useRef, useState } from 'react'
import { useToast } from '@/components/ui/toast'

export type ActionResult<T> = { ok: true; value: T } | { ok: false }

/**
 * Runs a save against the database with the three things every screen needs:
 * a busy flag for the button, protection against double taps, and a visible
 * error message when the save is refused or the connection drops.
 */
export function useAction() {
  const { addToast } = useToast()
  const [busy, setBusy] = useState(false)
  const running = useRef(false)

  const run = useCallback(async <T,>(action: () => Promise<T>, errorTitle = 'Not saved'): Promise<ActionResult<T>> => {
    if (running.current) return { ok: false }
    running.current = true
    setBusy(true)
    try {
      return { ok: true, value: await action() }
    } catch (err) {
      addToast({
        type: 'error',
        title: errorTitle,
        description: err instanceof Error ? err.message : 'Please try again.',
      })
      return { ok: false }
    } finally {
      running.current = false
      setBusy(false)
    }
  }, [addToast])

  return { busy, run }
}
