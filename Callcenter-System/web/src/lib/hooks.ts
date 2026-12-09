import { useEffect, useState } from 'react'
import { api } from '../api/endpoints'

/** Current time, refreshed every `ms` (for ticket ages). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(t)
  }, [ms])
  return now
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return v
}

const HEARTBEAT_MS = 30_000

/** POST /api/me/heartbeat on every visibility change and every 30 s (STRUCTURE_UX §6.1 #1). */
export function usePresence(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const beat = () => {
      api.heartbeat(document.visibilityState === 'visible').catch(() => {
        // a missed heartbeat only makes us look offline for a moment; 401 is handled by the client
      })
    }
    beat()
    document.addEventListener('visibilitychange', beat)
    const t = window.setInterval(beat, HEARTBEAT_MS)
    return () => {
      document.removeEventListener('visibilitychange', beat)
      window.clearInterval(t)
    }
  }, [enabled])
}
