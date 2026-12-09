// Browser Notification (still inside the web app, STRUCTURE_UX §4), used when the tab is hidden.

export type Permission = NotificationPermission | 'unsupported'

export function notificationPermission(): Permission {
  return 'Notification' in window ? Notification.permission : 'unsupported'
}

export async function askNotificationPermission(): Promise<Permission> {
  if (!('Notification' in window)) return 'unsupported'
  if (Notification.permission !== 'default') return Notification.permission
  try {
    return await Notification.requestPermission()
  } catch {
    return Notification.permission
  }
}

export function notifyBrowser(title: string, body: string, tag: string, onClick?: () => void): void {
  if (notificationPermission() !== 'granted') return
  try {
    const n = new Notification(title, { body, tag })
    n.onclick = () => {
      window.focus()
      onClick?.()
      n.close()
    }
  } catch {
    // some browsers only allow notifications from a service worker; the toast and sound still work
  }
}
