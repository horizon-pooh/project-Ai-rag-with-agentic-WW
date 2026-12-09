// The close-case options, shared by the close dialog, the right panel and the chat headers.
// Fetched once per page load; the admin page pushes its fresh list in after every change, and the
// close dialog refetches when it opens, so a change shows up without a reload.
import { useEffect, useSyncExternalStore } from 'react'
import { api } from '../api/endpoints'
import type { Disposition } from '../api/types'
import { errorText } from './format'

export interface DispositionsState {
  /** every option incl. inactive, in `sort_order`; null = not loaded yet */
  items: Disposition[] | null
  error: string | null
}

let state: DispositionsState = { items: null, error: null }
let inflight: Promise<void> | null = null
// Bumped by every load and every push, so an older response never overwrites a newer list.
let version = 0
const listeners = new Set<() => void>()

function set(next: DispositionsState): void {
  state = next
  for (const fn of listeners) fn()
}

function load(): Promise<void> {
  if (inflight) return inflight
  const mine = ++version
  inflight = api
    .dispositions()
    .then((items) => {
      if (mine === version) set({ items, error: null })
    })
    .catch((e: unknown) => {
      // keep a list we already have; show the error only when there is nothing to show
      if (mine === version && state.items === null) set({ items: null, error: errorText(e) })
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** Refetch from the server, or take `items` (the full list incl. inactive) as the new list. */
export function refreshDispositions(items?: Disposition[]): void {
  if (items) {
    version++
    set({ items: [...items].sort((a, b) => a.sort_order - b.sort_order), error: null })
  } else {
    void load()
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

const getSnapshot = (): DispositionsState => state

/** The shared list; loads it on first use (and retries after an error). */
export function useDispositions(): DispositionsState {
  const snap = useSyncExternalStore(subscribe, getSnapshot)
  useEffect(() => {
    if (state.items === null) void load()
  }, [])
  return snap
}

/** The option's label; inactive options are still in the list, so old tickets keep theirs. */
export function dispositionLabel(key: string, list: Disposition[] | null): string {
  return list?.find((d) => d.key === key)?.label ?? key
}

/** One line, at most `max` characters (whole Thai letters: never cuts a vowel or tone mark off). */
export function shortenNote(note: string, max = 40): string {
  const flat = note.replace(/\s+/g, ' ').trim()
  const chars =
    typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter('th', { granularity: 'grapheme' }).segment(flat), (s) => s.segment)
      : Array.from(flat)
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}…` : flat
}
