import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useEvents, type LiveStatus } from '../api/useEvents'
import type { LiveEvent } from '../api/types'

/** A live event from the server, or `resync` = "refetch everything you show". */
export type BusEvent = LiveEvent | { type: 'resync' }
type Listener = (ev: BusEvent) => void

interface LiveValue {
  status: LiveStatus
  subscribe: (fn: Listener) => () => void
  /** ask every page to refetch (after a reconnect, or after a 409) */
  resync: () => void
}

const LiveContext = createContext<LiveValue | null>(null)

export function LiveProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const listeners = useRef(new Set<Listener>())

  const publish = useCallback((ev: BusEvent) => {
    for (const fn of [...listeners.current]) fn(ev)
  }, [])
  const resync = useCallback(() => publish({ type: 'resync' }), [publish])
  const status = useEvents(enabled, publish, resync)

  const subscribe = useCallback((fn: Listener) => {
    listeners.current.add(fn)
    return () => {
      listeners.current.delete(fn)
    }
  }, [])

  const value = useMemo(() => ({ status, subscribe, resync }), [status, subscribe, resync])
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>
}

export function useLive(): LiveValue {
  const v = useContext(LiveContext)
  if (!v) throw new Error('useLive outside LiveProvider')
  return v
}

/** Calls `handler` for every live event; the latest handler is always used. */
export function useLiveEvent(handler: Listener): void {
  const { subscribe } = useLive()
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => subscribe((ev) => ref.current(ev)), [subscribe])
}
