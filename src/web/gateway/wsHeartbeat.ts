import { WebSocket } from 'ws'
import { cliClients, sockets } from '../core/state.js'

const HEARTBEAT_INTERVAL_MS = 30_000
const HEARTBEAT_MAX_MISS = 2
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
const wsMisses = new WeakMap<WebSocket, number>()

export function markAlive(ws: WebSocket): void {
  wsMisses.set(ws, 0)
  ws.on('pong', () => wsMisses.set(ws, 0))
}

export function startSocketHeartbeat(): void {
  if (heartbeatTimer) return
  heartbeatTimer = setInterval(() => {
    for (const c of [...sockets, ...cliClients.values()]) {
      if (c.readyState !== WebSocket.OPEN) continue
      const misses = wsMisses.get(c) ?? 0
      if (misses >= HEARTBEAT_MAX_MISS) {
        console.log(`[gateway] 心跳超时（${HEARTBEAT_MAX_MISS} 次无 pong），回收僵尸连接`)
        try {
          c.terminate()
        } catch {
          /* 已断忽略 */
        }
        continue
      }
      wsMisses.set(c, misses + 1)
      try {
        c.ping()
      } catch {
        /* 已断忽略，下轮 readyState 检查兜住 */
      }
    }
  }, HEARTBEAT_INTERVAL_MS)
  heartbeatTimer.unref?.()
}

export function stopSocketHeartbeat(): void {
  if (!heartbeatTimer) return
  clearInterval(heartbeatTimer)
  heartbeatTimer = null
}
