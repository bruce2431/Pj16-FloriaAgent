import type { ChildProcess } from 'node:child_process'
import { WebSocket } from 'ws'
import { cliClients, webSessions } from '../core/state.js'

const registrations = new Map<string, { job: Promise<string>; spawning: boolean }>()
type PendingDelivery = { frame: Record<string, unknown>; sent: boolean }
const pendingDeliveries = new Map<string, PendingDelivery[]>()
const registrationWaiters = new Map<string, Set<() => void>>()

export function notifyCliRegistered(sid: string): void {
  if (registrations.get(sid)?.spawning && !webSessions.has(sid)) {
    webSessions.set(sid, { sessionId: sid, clients: new Set(), startedAt: Date.now(), lastActive: Date.now() })
  }
  flushPendingDeliveries(sid)
  const callbacks = registrationWaiters.get(sid)
  registrationWaiters.delete(sid)
  if (callbacks) for (const ready of callbacks) ready()
}

export function waitForCli(sid: string, timeout: number, child?: ChildProcess, direct = false): Promise<void> {
  if (cliClients.get(sid)?.readyState === WebSocket.OPEN) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const callbacks = registrationWaiters.get(sid) ?? new Set()
    registrationWaiters.set(sid, callbacks)
    const finish = (error?: Error) => {
      clearTimeout(timer)
      callbacks.delete(ready)
      if (!callbacks.size) registrationWaiters.delete(sid)
      child?.off('exit', onExit)
      child?.off('error', finish)
      if (error) reject(error)
      else resolve()
    }
    const ready = () => finish()
    const onExit = (code: number | null) => {
      // wt 正常退出只代表完成中转，直连引擎在握手前退出则一定失败。
      if (direct || code !== 0) finish(new Error('CLI 注册前退出（exit ' + (code ?? '?') + '）'))
    }
    const timer = setTimeout(() => finish(new Error('会话启动超时（' + timeout / 1000 + 's 内未完成网关注册）')), timeout)
    callbacks.add(ready)
    child?.once('exit', onExit)
    child?.once('error', finish)
  })
}

function flushPendingDeliveries(sessionId: string): void {
  const q = pendingDeliveries.get(sessionId)
  if (!q?.length) return
  const t = cliClients.get(sessionId)
  if (!t || t.readyState !== WebSocket.OPEN) return
  pendingDeliveries.delete(sessionId)
  for (const item of q) {
    try {
      t.send(JSON.stringify(item.frame))
      item.sent = true
    } catch {
      // 每条消息单独结算，发送失败不能阻断注册通知。
    }
  }
}

// 同 sid 共用启动或重连期限。注册回调先补投、再唤醒等待方，不为每帧另起计时器。
export function waitForReconnection(sid: string): Promise<string> {
  return launchOnce(sid, async () => {
    await waitForCli(sid, 20_000)
    return sid
  }, false)
}

export async function stageDelivery(
  sid: string,
  frame: Record<string, unknown>,
  registration: Promise<string>,
): Promise<void> {
  const queue = pendingDeliveries.get(sid) ?? []
  const item = { frame, sent: false }
  queue.push(item)
  pendingDeliveries.set(sid, queue)
  try {
    await registration
    if (!item.sent) throw new Error('会话恢复后仍未连接，消息未投递')
  } finally {
    if (pendingDeliveries.get(sid) === queue) pendingDeliveries.delete(sid)
  }
}

export function isLaunching(sid: string): boolean {
  return registrations.has(sid)
}

export function launchOnce(sid: string, launch: () => Promise<string>, spawning = true): Promise<string> {
  const current = registrations.get(sid)
  if (current) return current.job
  const job = Promise.resolve().then(launch).finally(() => {
    registrations.delete(sid)
  })
  registrations.set(sid, { job, spawning })
  return job
}
