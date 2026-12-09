// Unsent replies, per ticket, in this page's memory only (C4). Nothing goes to localStorage,
// sessionStorage or IndexedDB (the web stores nothing, owner 2026-11-26): a reload, a logout or
// an ended session drops them. Closing or reloading the tab while one is typed asks first.

const drafts = new Map<number, string>()

export function getDraft(ticketId: number): string {
  return drafts.get(ticketId) ?? ''
}

export function setDraft(ticketId: number, text: string): void {
  if (text.trim()) drafts.set(ticketId, text)
  else drafts.delete(ticketId)
}

export function clearDrafts(): void {
  drafts.clear()
}

export function hasDrafts(): boolean {
  return drafts.size > 0
}

window.addEventListener('beforeunload', (e) => {
  if (!hasDrafts()) return
  e.preventDefault()
  // older browsers need a value; every current browser shows its own text
  e.returnValue = ''
})
