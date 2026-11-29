import type { IncomingMessage, ServerResponse } from 'node:http'
import { sseClients } from '../core/state.js'
import { triggerIdleShutdownCheck } from './transport.js'

const SSE_HEARTBEAT_INTERVAL_MS = 15_000
const SSE_BACKPRESSURE_DESTROY_MS = 30_000
let sseHeartbeatTimer: ReturnType<typeof setInterval> | null = null

export function registerSseClient(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  const client: { res: ServerResponse; stuckSince?: number } = { res }
  sseClients.add(client)
  triggerIdleShutdownCheck()
  res.socket?.setKeepAlive(true, 15_000)
  res.on('drain', () => {
    client.stuckSince = undefined
  })
  res.on('error', () => {
    sseClients.delete(client)
    triggerIdleShutdownCheck()
  })
  res.write(`data: ${JSON.stringify({ type: 'hello', time: Date.now() })}\n\n`)
  req.on('close', () => {
    sseClients.delete(client)
    triggerIdleShutdownCheck()
  })
}

export function startSseHeartbeat(): void {
  if (sseHeartbeatTimer) return
  sseHeartbeatTimer = setInterval(() => {
    const frame = `event: heartbeat\ndata: ${JSON.stringify({ t: Date.now() })}\n\n`
    for (const c of [...sseClients]) {
      if (c.res.destroyed || c.res.writableEnded) {
        sseClients.delete(c)
        continue
      }
      if (c.stuckSince !== undefined && Date.now() - c.stuckSince > SSE_BACKPRESSURE_DESTROY_MS) {
        console.log('[gateway] SSE 背压超时，销毁连接交由客户端重连')
        sseClients.delete(c)
        try {
          c.res.destroy()
        } catch {
          /* 已断忽略 */
        }
        triggerIdleShutdownCheck()
        continue
      }
      try {
        if (!c.res.write(frame)) {
          if (c.stuckSince === undefined) c.stuckSince = Date.now()
        } else {
          c.stuckSince = undefined
        }
      } catch {
        sseClients.delete(c)
        triggerIdleShutdownCheck()
      }
    }
  }, SSE_HEARTBEAT_INTERVAL_MS)
  sseHeartbeatTimer.unref?.()
}

export function stopSseHeartbeat(): void {
  if (!sseHeartbeatTimer) return
  clearInterval(sseHeartbeatTimer)
  sseHeartbeatTimer = null
}
