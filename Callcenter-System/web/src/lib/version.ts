import { useEffect, useState } from 'react'

const CHECK_MS = 5 * 60_000

/** True once /version.json names a build other than the one running in this tab (W2). The dev
 * server has no version.json: then it stays false. */
export function useNewVersion(): boolean {
  const [newer, setNewer] = useState(false)
  useEffect(() => {
    if (newer) return
    let stop = false
    const check = () => {
      fetch('/version.json', { cache: 'no-store', credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((v: unknown) => {
          const build = typeof v === 'object' && v !== null ? (v as { build?: unknown }).build : null
          if (!stop && typeof build === 'string' && build !== __BUILD_ID__) setNewer(true)
        })
        .catch(() => {
          // offline or no file: try again next round
        })
    }
    check()
    const t = window.setInterval(check, CHECK_MS)
    return () => {
      stop = true
      window.clearInterval(t)
    }
  }, [newer])
  return newer
}
