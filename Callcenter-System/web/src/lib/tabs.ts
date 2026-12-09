// Several tabs of the app in one browser: only one of them plays sounds and shows browser
// notifications (W3). Tabs say hello on a BroadcastChannel every 2 s; the tab with the smallest
// id among those heard in the last 5 s leads. Nothing is stored; a browser without
// BroadcastChannel makes every tab lead (as before).

const ID = Math.floor(Math.random() * 2 ** 31)
const seen = new Map<number, number>() // tab id -> last hello (ms)
const channel: BroadcastChannel | null = typeof BroadcastChannel === 'function' ? new BroadcastChannel('lc-tabs') : null

function hello(): void {
  channel?.postMessage({ id: ID })
}

if (channel) {
  channel.onmessage = (e: MessageEvent<{ id?: unknown; bye?: unknown }>) => {
    const id = e.data?.id
    if (typeof id !== 'number') return
    if (e.data.bye) seen.delete(id)
    else seen.set(id, Date.now())
  }
  hello()
  window.setInterval(hello, 2000)
  window.addEventListener('pagehide', () => channel.postMessage({ id: ID, bye: true }))
}

/** True when this tab should ring and notify. */
export function isLeaderTab(): boolean {
  const now = Date.now()
  for (const [id, at] of seen) {
    if (now - at > 5000) seen.delete(id)
    else if (id < ID) return false
  }
  return true
}
