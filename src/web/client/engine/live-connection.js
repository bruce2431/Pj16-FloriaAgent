import { apiUrl, forceWsReconnect, needToken } from './gateway.js'
import { handleSseMessage } from './live.js'
import { live } from './state.js'

/* @module engine/live-connection.js */

  // The generation guard discards callbacks from replaced connections.
  let esGen = 0
  let lastSseDataAt = 0
  let sseFailStreak = 0
  let watchdogTimer = null
  const SSE_WATCHDOG_MS = 45_000
  const SSE_RECONNECT_DELAY_MS = 3000

  function closeEs() {
    if (live.es) { try { live.es.close() } catch { /* 已断忽略 */ } live.es = null }
  }

  function rebuildEs() {
    if (!('EventSource' in window)) return
    if (needToken()) return
    closeEs()
    esGen++
    const gen = esGen
    lastSseDataAt = Date.now()
    const es = new EventSource(apiUrl('/gateway/events'))
    live.es = es
    es.onmessage = (e) => {
      if (gen !== esGen) return
      sseFailStreak = 0
      lastSseDataAt = Date.now()
      let ev
      try { ev = JSON.parse(e.data) } catch { return }
      handleSseMessage(ev)
    }
    es.addEventListener('heartbeat', () => {
      if (gen !== esGen) return
      sseFailStreak = 0
      lastSseDataAt = Date.now()
    })
    es.onerror = () => {
      if (gen !== esGen) return
      closeEs()
      sseFailStreak++
      if (sseFailStreak >= 3) { sseFailStreak = 0; forceWsReconnect() }
      setTimeout(() => { if (gen === esGen) rebuildEs() }, SSE_RECONNECT_DELAY_MS)
    }
  }

  function startSseWatchdog() {
    if (watchdogTimer) return
    watchdogTimer = setInterval(() => {
      if (!live.es) return
      if (Date.now() - lastSseDataAt <= SSE_WATCHDOG_MS) return
      lastSseDataAt = Date.now()
      sseFailStreak++
      if (sseFailStreak >= 3) { sseFailStreak = 0; forceWsReconnect(); return }
      rebuildEs()
    }, 5000)
    watchdogTimer.unref?.()
  }

  function noteWsOpen() { sseFailStreak = 0; rebuildEs() }
  function noteWsClosed() { closeEs(); esGen++ }

  function initLive() {
    if (window.__FLORIA_DEMO__) return
    if (!('EventSource' in window)) return
    if (live.es) return
    rebuildEs()
    startSseWatchdog()
  }

export { initLive, noteWsClosed, noteWsOpen }
