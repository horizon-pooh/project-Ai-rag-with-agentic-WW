import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import AppShell from './components/AppShell'
import { ChatIcon } from './components/Icons'
import DevHome from './components/DevHome'
import ErrorBoundary from './components/ErrorBoundary'
import { EmptyState } from './components/Ui'
import AdminLayout from './pages/AdminLayout'
import AdminPage from './pages/AdminPage'
import ChatPage from './pages/ChatPage'
import DashboardPage from './pages/DashboardPage'
import DispositionsPage from './pages/DispositionsPage'
import HelpPage from './pages/HelpPage'
import InboxPage from './pages/InboxPage'
import LoginPage from './pages/LoginPage'
import RoleRulesPage from './pages/RoleRulesPage'
import { AlertsProvider } from './state/alerts'
import { AuthProvider, useAuth } from './state/auth'
import { LiveProvider } from './state/live'
import { ToastProvider } from './state/toast'

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <ErrorBoundary>
          <Routes>
            <Route path="/login" element={<LoginRoute />} />
            <Route element={<RequireAuth />}>
              <Route path="/" element={<InboxPage />}>
                <Route
                  index
                  element={
                    <div className="pane-center">
                      <EmptyState
                        icon={<ChatIcon size={28} />}
                        title="เลือกลูกค้าจากรายการทางซ้ายเพื่อเปิดหน้าแชท"
                        hint="ข้อความของลูกค้า ข้อมูลลูกค้า และปุ่มรับเคส/ปิดเคส จะแสดงที่นี่"
                      />
                    </div>
                  }
                />
                <Route path="tickets/:id" element={<ChatPage />} />
              </Route>
              <Route path="/help" element={<HelpPage />} />
              <Route
                path="/admin"
                element={
                  <RequireAdmin>
                    <AdminLayout />
                  </RequireAdmin>
                }
              >
                <Route index element={<AdminPage key="all" view="all" />} />
                <Route path="pending" element={<AdminPage key="pending" view="pending" />} />
                <Route path="special" element={<AdminPage key="special" view="special" />} />
                <Route path="rules" element={<RoleRulesPage />} />
                <Route path="dispositions" element={<DispositionsPage />} />
                <Route path="dashboard" element={<DashboardPage />} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
          </ErrorBoundary>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  )
}

function Loading() {
  return <p className="page-center loading">กำลังโหลด…</p>
}

function SessionCheckFailed() {
  const { recheck } = useAuth()
  return (
    <div className="page-center">
      <div className="alert alert-error" role="alert">
        ติดต่อเซิร์ฟเวอร์ไม่ได้
      </div>
      <button type="button" className="btn primary" onClick={recheck}>
        ลองใหม่
      </button>
    </div>
  )
}

interface FromState {
  from?: string
}

function LoginRoute() {
  const { me, checkError } = useAuth()
  const location = useLocation()
  if (checkError) return <SessionCheckFailed />
  if (me === undefined) return <Loading />
  if (me) {
    const from = (location.state as FromState | null)?.from
    return <Navigate to={from && from !== '/login' ? from : '/'} replace />
  }
  return <LoginPage />
}

function RequireAuth() {
  const { me, checkError } = useAuth()
  const location = useLocation()
  if (checkError) return <SessionCheckFailed />
  if (me === undefined) return <Loading />
  if (me === null) {
    const state: FromState = { from: location.pathname + location.search }
    return <Navigate to="/login" replace state={state} />
  }
  // dev: system dashboard only, no Inbox and no live ticket events (the server refuses them anyway)
  if (me.role === 'dev') return <DevHome />
  return (
    <LiveProvider enabled>
      <AlertsProvider>
        <AppShell>
          <ErrorBoundary resetKey={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </AppShell>
      </AlertsProvider>
    </LiveProvider>
  )
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  return me?.role === 'admin' ? <>{children}</> : <Navigate to="/" replace />
}
