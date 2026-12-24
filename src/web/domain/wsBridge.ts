import { WebSocket } from 'ws'
import { cliClients } from '../core/state.js'
import type { DeliveryFeedback } from '../core/types.js'
import {
  sessionProjectRootOf,
  spawnWebSession,
  webSessionEntryAlive,
} from './webSessions.js'
import { isLaunching, stageDelivery, waitForReconnection } from './cliRegistration.js'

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
  const spawning = isLaunching(sessionId)
  let registration: Promise<string>
  if (spawning || webSessionEntryAlive(sessionId)) {
    fb.staged(spawning)
    registration = waitForReconnection(sessionId)
  } else {
    const loc = sessionProjectRootOf(sessionId)
    if (!loc) {
      fb.done(false, '目标会话未在线，且磁盘上找不到该会话文件')
      return
    }
    fb.resuming()
    registration = spawnWebSession(sessionId, loc)
  }
  // launchOnce 在微任务中启动，当前帧在让出事件循环之前已入队。
  void stageDelivery(sessionId, frame, registration).then(
    () => fb.done(true),
    (e) => fb.done(false, '恢复会话失败：' + ((e as Error)?.message || e)),
  )
}
