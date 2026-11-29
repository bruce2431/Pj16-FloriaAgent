import { WebSocket } from 'ws'
import { cliClients } from '../core/state.js'
import type { DeliveryFeedback } from '../core/types.js'
import {
  pendingDeliveries,
  sessionProjectRootOf,
  spawningPromises,
  spawnWebSession,
  webSessionEntryAlive,
} from './webSessions.js'

const approvalTrail: Array<{ ts: number; ev: string; sessionId?: string; requestId?: string; detail?: string }> = []

export function approvalTrailPush(ev: string, sessionId?: string, requestId?: string, detail?: string): void {
  approvalTrail.push({ ts: Date.now(), ev, sessionId, requestId, detail })
  if (approvalTrail.length > 500) approvalTrail.splice(0, approvalTrail.length - 500)
}

export function approvalTrailSnapshot(): unknown[] {
  return approvalTrail.slice(-50).reverse()
}

const pendingApprovals = new Map<string, { sessionId: string; payload: unknown }>()

export function pendingApprovalsSet(sessionId: string, requestId: string, payload: unknown): void {
  pendingApprovals.set(requestId, { sessionId, payload })
}

export function pendingApprovalsDrop(requestId: unknown): void {
  if (typeof requestId === 'string' && requestId) pendingApprovals.delete(requestId)
}

export function pendingApprovalsDropSession(sessionId: string): void {
  for (const [requestId, e] of pendingApprovals) if (e.sessionId === sessionId) pendingApprovals.delete(requestId)
}

export function pendingApprovalsReplay(ws: WebSocket, sessionId: string): void {
  for (const [, e] of pendingApprovals) {
    if (e.sessionId !== sessionId) continue
    try {
      ws.send(JSON.stringify(e.payload))
    } catch {
      /* 连接已断，忽略 */
    }
  }
}

const resumingSessions = new Map<string, Promise<unknown>>()

export function deliverToSession(
  sessionId: string,
  frame: Record<string, unknown>,
  fb: DeliveryFeedback,
): void {
  const target = cliClients.get(sessionId)
  if (target && target.readyState === WebSocket.OPEN) {
    try {
      target.send(JSON.stringify(frame))
      fb.done(true)
    } catch (e) {
      fb.done(false, '投递失败：' + ((e as Error)?.message ?? String(e)))
    }
    return
  }
  const spawning = spawningPromises.has(sessionId)
  if (spawning || webSessionEntryAlive(sessionId)) {
    const q = pendingDeliveries.get(sessionId) ?? []
    q.push(frame)
    pendingDeliveries.set(sessionId, q)
    fb.staged(spawning)
    fb.done(true)
    return
  }
  resumeAndDeliver(sessionId, frame, fb)
}

function resumeAndDeliver(sessionId: string, frame: Record<string, unknown>, fb: DeliveryFeedback): void {
  const loc = sessionProjectRootOf(sessionId)
  if (!loc) {
    fb.done(false, '目标会话未在线，且磁盘上找不到该会话文件')
    return
  }
  fb.resuming()
  let p = resumingSessions.get(sessionId)
  if (!p) {
    p = spawnWebSession(sessionId, loc.projectLabel).finally(() => resumingSessions.delete(sessionId))
    resumingSessions.set(sessionId, p)
  }
  p.then(() => {
    const t0 = Date.now()
    const tryInject = (): void => {
      const t = cliClients.get(sessionId)
      if (t && t.readyState === WebSocket.OPEN) {
        try {
          t.send(JSON.stringify(frame))
          fb.done(true)
        } catch (e) {
          fb.done(false, '投递失败：' + ((e as Error)?.message ?? String(e)))
        }
      } else if (Date.now() - t0 < 5000) {
        setTimeout(tryInject, 400)
      } else {
        fb.done(false, '会话恢复后仍未连接，消息未投递')
      }
    }
    tryInject()
  }).catch((e) => {
    fb.done(false, '恢复会话失败：' + ((e as Error)?.message || e))
  })
}
