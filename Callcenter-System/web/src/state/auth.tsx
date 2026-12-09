import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isApiError, setUnauthenticatedHandler } from '../api/client'
import { api } from '../api/endpoints'
import type { Me } from '../api/types'
import { clearDrafts } from '../lib/drafts'

interface AuthValue {
  /** undefined = still checking the session; null = logged out */
  me: Me | null | undefined
  /** network/server error while checking the session (not a 401) */
  checkError: boolean
  /** the session ended under us (expired, or logged out in another tab): the login page says so */
  sessionEnded: boolean
  login: (domain: string, username: string, password: string) => Promise<Me>
  logout: () => Promise<void>
  setMe: (me: Me) => void
  recheck: () => void
}

const AuthContext = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null | undefined>(undefined)
  const [checkError, setCheckError] = useState(false)
  const [sessionEnded, setSessionEnded] = useState(false)
  const meRef = useRef(me)
  meRef.current = me

  const recheck = useCallback(() => {
    setCheckError(false)
    api
      .me()
      .then(setMeState)
      .catch((e: unknown) => {
        if (isApiError(e, 'unauthenticated')) setMeState(null)
        else setCheckError(true)
      })
  }, [])

  useEffect(() => {
    // any 401 `unauthenticated` from any request → logged out → the router shows the login page.
    // Unsent drafts go too: the next person at this shared branch PC must not see them (C4).
    setUnauthenticatedHandler(() => {
      clearDrafts()
      if (meRef.current) setSessionEnded(true)
      setMeState(null)
    })
    recheck()
    return () => setUnauthenticatedHandler(null)
  }, [recheck])

  const login = useCallback(async (domain: string, username: string, password: string) => {
    const m = await api.login(domain, username, password)
    setSessionEnded(false)
    setMeState(m)
    return m
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.logout()
    } finally {
      // A full page load drops everything this tab holds in memory (chats, drafts), so Back
      // cannot bring a customer's chat back on a shared PC (C5).
      clearDrafts()
      window.location.replace('/login')
    }
  }, [])

  const setMe = useCallback((m: Me) => setMeState(m), [])

  const value = useMemo(
    () => ({ me, checkError, sessionEnded, login, logout, setMe, recheck }),
    [me, checkError, sessionEnded, login, logout, setMe, recheck],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const v = useContext(AuthContext)
  if (!v) throw new Error('useAuth outside AuthProvider')
  return v
}

/** For pages behind the login guard. */
export function useMe(): Me {
  const { me } = useAuth()
  if (!me) throw new Error('useMe without a session')
  return me
}
