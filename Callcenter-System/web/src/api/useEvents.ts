import { useEffect, useRef, useState } from 'react'
import { isApiError } from './client'
import { api } from './endpoints'
import { LIVE_EVENT_TYPES, type LiveEvent } from './types'

export type LiveStatus = 'connecting' | 'open' | 'down'

const MAX_BACKOFF_MS = 30_000

function parseEvent(type: LiveEvent['type'], raw: string): LiveEvent | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null) return null
  const d = data as Record<string, unknown>
  const ticketId = d.ticket_id
  if (typeof ticketId !== 'number') return null
  const num = (key: string): number => {
    const v = d[key]
    return typeof v === 'number' ? v : 0
  }
  switch (type) {
    case 'ticket_message':
      return { type, ticket_id: ticketId, message_id: num('message_id') }
    case 'ticket_claimed':
    case 'ticket_released':
      return { type, ticket_id: ticketId, user_id: num('user_id') }
    default:
      return { type, ticket_id: ticketId }
  }
}

/**
 * EventSource on /api/events with our own reconnect + backoff.
 * The server does not replay missed events, so `onOpen` fires on every (re)connect and the
 * caller refetches its lists there.
 */
export function useEvents(
  enabled: boolean,
  onEvent: (ev: LiveEvent) => void,
  onOpen: () => void,
): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>('connecting')
  const onEventRef = useRef(onEvent)
  const onOpenRef = useRef(onOpen)
  onEventRef.current = onEvent
  onOpenRef.current = onOpen

  useEffect(() => {
    if (!enabled) return
    let source: EventSource | null = null
    let timer: number | undefined
    let attempt = 0
    let stopped = false

    const connect = () => {
      if (stopped) return
      const es = new EventSource('/api/events')
      source = es
      es.onopen = () => {
        attempt = 0
        setStatus('open')
        onOpenRef.current()
      }
      es.onerror = () => {
        // EventSource would retry on its own, but it gives up for good on an HTTP error
        // (401, 503…), so close it and retry ourselves with backoff.
        es.close()
        if (source === es) source = null
        setStatus('down')
        schedule()
      }
      for (const type of LIVE_EVENT_TYPES) {
        es.addEventListener(type, (e: MessageEvent<string>) => {
          const ev = parseEvent(type, e.data)
          if (ev) onEventRef.current(ev)
        })
      }
    }

    const schedule = () => {
      if (stopped) return
      const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt) + Math.random() * 500
      attempt += 1
      timer = window.setTimeout(async () => {
        // EventSource cannot see the status code. The server ends the stream when the session is
        // revoked/expired/blocked; then /api/me answers 401, the client's handler logs out (→ login
        // page) and we stop here instead of retrying forever. A server restart just reconnects.
        try {
          await api.me()
        } catch (e) {
          if (isApiError(e, 'unauthenticated')) {
            stopped = true
            return
          }
        }
        connect()
      }, delay)
    }

    setStatus('connecting')
    connect()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      source?.close()
    }
  }, [enabled])

  return status
}
