# Staff web (React + Vite + TypeScript)

The staff inbox/chat page. It only talks to the staff API of ② Core API (`app/api/staff/`);
UI text is Thai only.

## Dev

Needs Node.js 20.19+ (Vite 7).

```
cd web
npm install
npm run dev          # http://localhost:5173
```

Run the backend (FastAPI) on `127.0.0.1:8001` at the same time. Vite proxies `/api/*` there,
including the SSE stream `/api/events`, so the browser sees one origin and the `lc_session`
cookie (SameSite=Strict) works.

## Build

```
npm run build        # type-check, then write web/dist
```

The backend serves `web/dist` (and should answer unknown non-`/api` paths with
`index.html`, because the app uses client-side routes such as `/tickets/12` and `/admin`).

## Layout

```
src/api/         client (fetch + CSRF header + ApiError), endpoint functions, contract types, SSE hook
src/state/       React contexts: auth, live events, toasts, alerts (sound/title/browser notifications)
src/lib/         Web Audio sounds, browser Notification, small hooks (heartbeat, debounce), Thai labels
src/components/  app shell (header with who is logged in, theme toggle, banners), message list (history segments, images), image viewer, right panel, close dialog
src/pages/       login, inbox (+ chat inside it), admin
```

## Notifications (in the web only)

- New ticket: toast, sound and a browser Notification (when the tab is hidden) for everyone logged in;
  there is no shift switch. The tab title shows the number of waiting tickets.
- Unclaimed overdue ticket: red label in the list, an alarm every minute until someone claims it
  (everyone logged in), and a red banner for admins.
- Sounds are generated with the Web Audio API. Browsers block sound until the first click on the page;
  the header shows a "click to enable sound" hint until then.
- Heartbeat: `POST /api/me/heartbeat` on every visibility change and every 30 s. Logged in with the page
  open = online (hidden tab included).
