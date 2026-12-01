import { useEffect, useState } from 'react'

export function useRemainingSeconds(deadline, serverNow) {
  const [seconds, setSeconds] = useState(null)
  useEffect(() => {
    if (!deadline) { setSeconds(null); return }
    const expiresAfter = Date.parse(deadline) - (serverNow ? Date.parse(serverNow) : Date.now())
    if (!Number.isFinite(expiresAfter)) { setSeconds(null); return }
    const sampledAt = performance.now()
    const tick = () => setSeconds(Math.max(0, Math.ceil((expiresAfter - (performance.now() - sampledAt)) / 1000)))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [deadline, serverNow])
  return seconds
}

export function clockTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
