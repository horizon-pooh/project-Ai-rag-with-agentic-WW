// Light/dark theme. index.html applies it before the first paint; this module keeps it in step.
// No saved choice = follow the OS setting (and its changes). A click on the toggle saves the choice.
import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark'

const KEY = 'lc.theme' // same key as the inline script in index.html
const listeners = new Set<() => void>()

function saved(): Theme | null {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : null
  } catch {
    return null
  }
}

function osTheme(): Theme {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function current(): Theme {
  const v = document.documentElement.getAttribute('data-theme')
  return v === 'light' || v === 'dark' ? v : (saved() ?? osTheme())
}

function apply(t: Theme) {
  document.documentElement.setAttribute('data-theme', t)
  listeners.forEach((l) => l())
}

// Follow the OS while the user has not picked a theme.
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
  if (!saved()) apply(osTheme())
})

function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function setTheme(t: Theme) {
  try {
    localStorage.setItem(KEY, t)
  } catch {
    // private mode: the choice lasts for this page only
  }
  apply(t)
}

export function useTheme(): [Theme, () => void] {
  const theme = useSyncExternalStore(subscribe, current)
  return [theme, () => setTheme(theme === 'dark' ? 'light' : 'dark')]
}
