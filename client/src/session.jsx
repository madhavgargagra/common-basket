import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router'
import { io } from 'socket.io-client'
import { apiOrigin, request } from './api'

const SessionContext = createContext(null)

export function SessionProvider({ children }) {
  const [session, setSession] = useState(undefined)
  const [sessionError, setSessionError] = useState('')
  const current = useRef(undefined)
  const inProgress = useRef(null)
  const [smsDemo, setSmsDemo] = useState(false)
  const listeners = useRef(new Set())
  const [notifications, setNotifications] = useState([])
  const seen = useRef(new Set())
  const subscribe = useCallback(listener => {
    listeners.current.add(listener)
    return () => listeners.current.delete(listener)
  }, [])
  const dismissNotification = useCallback(id => {
    setNotifications(items => items.filter(item => item.id !== id))
  }, [])

  const save = useCallback(next => {
    current.current = next
    setSession(next)
    setSessionError('')
  }, [])

  const clearSession = useCallback(() => {
    setNotifications([])
    seen.current.clear()
    save(null)
  }, [save])

  const refresh = useCallback(() => {
    if (inProgress.current) return inProgress.current
    const previous = current.current
    if (previous === undefined) setSessionError('')
    inProgress.current = request('/auth/refresh', { method: 'POST', timeoutMs: 15_000 }).then(next => {
      if (current.current === previous) save(next)
      return current.current
    }).catch(error => {
      if (current.current !== previous) return current.current
      if (error.status === 401) save(null)
      else if (previous === undefined) setSessionError(error.message)
      throw error
    }).finally(() => { inProgress.current = null })
    return inProgress.current
  }, [save])

  const checkSession = useCallback(() => {
    refresh().catch(() => {})
    request('/auth/options').then(data => setSmsDemo(data.smsDemo)).catch(() => {})
  }, [refresh])
  useEffect(checkSession, [checkSession])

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
  const userId = session?.user.id
  const noticeSince = useRef(0)
  useEffect(() => {
    setNotifications([])
    seen.current.clear()
    noticeSince.current = Date.now()
  }, [userId])
  useEffect(() => {
    if (!token) return
    const socket = io(apiOrigin || window.location.origin, { auth: { token } })
    const emit = (type, id) => listeners.current.forEach(listener => listener(type, id))
    const queue = notice => {
      const id = notice.id ?? notice._id
      if (seen.current.has(id)) return
      seen.current.add(id)
      if (seen.current.size > 200) seen.current.delete(seen.current.values().next().value)
      setNotifications(items => [...items.slice(-9), { ...notice, id }])
      emit('notifications')
    }
    const controller = new AbortController()
    socket.on('connect', () => {
      emit('all')
      api('/notifications?limit=100&unread=true', { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted) result.items.filter(item => Date.parse(item.createdAt) >= noticeSince.current).reverse().forEach(queue)
      }).catch(() => {})
    })
    socket.on('resource:changed', emit)
    socket.on('batch:updated', () => emit('batch'))
    socket.on('order:updated', data => emit('order', data.id))
    socket.on('notification:new', queue)
    const timer = setTimeout(() => refresh().catch(() => {}), 13 * 60_000)
    const catchUp = () => {
      if (document.visibilityState === 'visible') {
        emit('all')
        if (!socket.active) refresh().catch(() => {})
      }
    }
    document.addEventListener('visibilitychange', catchUp)
    return () => {
      clearTimeout(timer)
      controller.abort()
      document.removeEventListener('visibilitychange', catchUp)
      socket.disconnect()
    }
  }, [token, pickupId, api, refresh])

  const value = useMemo(() => ({
    session, sessionError, checkSession, save, clearSession, api, smsDemo, subscribe, notifications, dismissNotification,
    updateUser(user) { save({ ...current.current, user }) }
  }), [session, sessionError, checkSession, save, clearSession, api, smsDemo, subscribe, notifications, dismissNotification])

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export const useSession = () => useContext(SessionContext)

export function SessionCheck() {
  const { sessionError, checkSession } = useSession()
  return <div className="page inner-page form-page">
    {sessionError ? <section className="panel">
      <h1>Account connection unavailable</h1>
      <p role="alert">{sessionError}</p>
      <button type="button" className="button button-dark" onClick={checkSession}>Try again</button>
    </section> : <p role="status">Loading your account…</p>}
  </div>
}

export function SignedInOnly({ customerOnly = false }) {
  const { session } = useSession()
  const location = useLocation()
  if (session === undefined) return <SessionCheck />
  if (!session) return <Navigate to="/sign-in" state={{ from: location.pathname + location.search }} replace />
  if (customerOnly && session.user.role !== 'CUSTOMER') return <Navigate to="/operations" replace />
  if (customerOnly && !session.user.name?.trim() && !/^\/(profile|address)\/?$/i.test(location.pathname)) {
    return <Navigate to="/profile" state={{ from: location.pathname + location.search }} replace />
  }
  return <Outlet />
}

const affectedPaths = {
  stock: /^\/(products|inventory)(\/|$)/,
  catalogue: /^\/(products|categories|inventory|admin\/(products|categories))(\/|$)/,
  network: /^\/(pickup-points|products|categories|batches\/current|admin\/(pickup-points|warehouses|staff|settings|exceptions))(\/|$)/,
  batch: /^\/(batches\/current|orders\/[^/]+)$/,
  operations: /^\/(batches(?!\/current)|trips|settlements\/my|disputes\/my|admin\/(dashboard|exceptions|disputes|pending-payments))(\/|$)/,
  wallet: /^\/(wallet|settlements\/my)(\/|$)/,
  audit: /^\/admin\/audit-logs(\/|$)/,
  notifications: /^\/notifications(\/|$)/
}

export function useResource(path, { keepDataOnError = false } = {}) {
  const { api, subscribe } = useSession()
  const [state, setState] = useState({ path: null, data: null, error: '' })
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion(value => value + 1), [])
  useEffect(() => {
    if (!path) return
    const endpoint = path.split('?')[0]
    let pending
    const unsubscribe = subscribe((type, id) => {
      const affected = type === 'all' || affectedPaths[type]?.test(endpoint) ||
        (type === 'order' && (endpoint === '/orders/my' || endpoint === '/orders/' + id))
      if (affected && !pending) pending = setTimeout(() => { pending = null; reload() }, 150)
    })
    return () => { unsubscribe(); clearTimeout(pending) }
  }, [path, reload, subscribe])
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    api(path, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setState({ path, data, error: '' }) })
      .catch(error => {
        if (!controller.signal.aborted) setState(previous => ({
          path, data: keepDataOnError && previous.path === path && (!error.status || error.status >= 500 || error.status === 429)
            ? previous.data : null, error: error.message
        }))
      })
    return () => controller.abort()
  }, [api, path, version, keepDataOnError])
  return state.path === path
    ? { ...state, loading: false, reload }
    : { data: null, error: '', loading: Boolean(path), reload }
}
