import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router'
import { io } from 'socket.io-client'
import { apiOrigin, request } from './api'

const SessionContext = createContext(null)

export function SessionProvider({ children }) {
  const [session, setSession] = useState(undefined)
  const current = useRef(undefined)
  const inProgress = useRef(null)
  const [smsDemo, setSmsDemo] = useState(false)
  const [live, setLive] = useState(null)
  const [latestNotification, setLatestNotification] = useState(null)

  const save = useCallback(next => {
    current.current = next
    setSession(next)
  }, [])

  const clearSession = useCallback(() => {
    setLive(null)
    setLatestNotification(null)
    save(null)
  }, [save])

  const refresh = useCallback(() => {
    inProgress.current ??= request('/auth/refresh', { method: 'POST' }).then(next => {
      save(next)
      return next
    }).catch(error => {
      if (error.status === 401 || current.current === undefined) save(null)
      throw error
    }).finally(() => { inProgress.current = null })
    return inProgress.current
  }, [save])

  useEffect(() => {
    refresh().catch(() => {})
    request('/auth/options').then(data => setSmsDemo(data.smsDemo)).catch(() => {})
  }, [refresh])

  const api = useCallback(async (path, options) => {
    const token = current.current?.accessToken
    try {
      return await request(path, { ...options, token })
    } catch (error) {
      if (error.status !== 401 || !token || options?.signal?.aborted) throw error
      const next = current.current?.accessToken !== token ? current.current : await refresh()
      if (!next) throw error
      return request(path, { ...options, token: next.accessToken })
    }
  }, [refresh])

  const token = session?.accessToken
  const pickupId = session?.user.pickupPointId
  useEffect(() => {
    if (!token) return
    const socket = io(apiOrigin || window.location.origin, { auth: { token }, transports: ['websocket'] })
    socket.on('batch:updated', data => setLive({ type: 'batch', data }))
    socket.on('order:updated', data => setLive({ type: 'order', data }))
    socket.on('notification:new', setLatestNotification)
    return () => socket.disconnect()
  }, [token, pickupId])

  const value = useMemo(() => ({
    session, save, clearSession, api, smsDemo, live, latestNotification,
    updateUser(user) { save({ ...current.current, user }) }
  }), [session, save, clearSession, api, smsDemo, live, latestNotification])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export const useSession = () => useContext(SessionContext)

export function SignedInOnly({ customerOnly = false }) {
  const { session } = useSession()
  const location = useLocation()
  if (session === undefined) return <p className="page" role="status">Loading your account…</p>
  if (!session) return <Navigate to="/sign-in" state={{ from: location.pathname + location.search }} replace />
  if (customerOnly && session.user.role !== 'CUSTOMER') return <Navigate to="/operations" replace />
  return <Outlet />
}

export function useResource(path) {
  const { api } = useSession()
  const [state, setState] = useState({ path: null, data: null, error: '' })
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion(value => value + 1), [])
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    api(path, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setState({ path, data, error: '' }) })
      .catch(error => { if (!controller.signal.aborted) setState({ path, data: null, error: error.message }) })
    return () => controller.abort()
  }, [api, path, version])
  return state.path === path
    ? { ...state, loading: false, reload }
    : { data: null, error: '', loading: Boolean(path), reload }
}
