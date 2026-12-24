import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { prepareExe } from './cliExecutable.js'
import { launchOnce, waitForCli, waitForReconnection } from './cliRegistration.js'
import { feature } from 'bun:bundle'
import { WebSocket } from 'ws'
import { getPortableRoot } from '../../utils/envUtils.js'
import {
  backendProcesses,
  CLI_RECENT_REGISTER_MS,
  cliClients,
  cliPids,
  cliRegisterAt,
  ENABLE_IDLE_RECLAIM,
  GLOBAL_PROJECT_LABEL,
  gwState,
  persistBackendRegistry,
  persistWebSessions,
  readBackendRegistry,
  sessionActivity,
  sessionModelLaunch,
  webSessions,
} from '../core/state.js'
import { triggerStopLocalGateway } from '../gateway/transport.js'
import type { EjectTarget } from '../core/types.js'
import { isDir, isPidAlive, killTree, killTreeExcept } from '../core/utils.js'
import { killBackend, reclaimIdleBackends } from './backends.js'

type SessionLocation = { cwd: string; projectLabel?: string }

// 恢复只需定位转录。沿用 findProjects 的全局优先、顶层目录顺序，不读其他项目的预览配置。
export function sessionProjectRootOf(sessionId: string): SessionLocation | null {
  if (!sessionId || /[\\/:]/.test(sessionId)) return null
  const root = getPortableRoot()
  const hasSession = (cwd: string) => existsSync(join(cwd, '.claude', 'projects', sessionId + '.jsonl'))
  if (hasSession(root)) return { cwd: root }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const cwd = join(root, entry.name)
    if (hasSession(cwd)) return { cwd, projectLabel: entry.name }
  }
  return null
}

export function webSessionProjectRoot(project: string | undefined): string {
  const root = getPortableRoot()
  const name = project?.trim()
  if (!name || name === GLOBAL_PROJECT_LABEL || /[\\/:]/.test(name)) return root
  const direct = resolve(root, name)
  return dirname(direct) === resolve(root) && isDir(direct) ? direct : root
}

export function detachWebSessionClient(ws: WebSocket): void {
  for (const p of webSessions.values()) {
    p.clients.delete(ws)
  }
}

export function webSessionEntryAlive(sid: string): boolean {
  const p = webSessions.get(sid)
  if (!p) return false
  return p.pid ? isPidAlive(p.pid) : cliClients.has(sid)
}

export function spawnWebSession(
  resume: string | undefined,
  location: SessionLocation,
  sidForNew?: string,
  opts?: { model?: string; provider?: string; permissionMode?: string },
): Promise<string> {
  if (gwState.ejecting) return Promise.reject(new Error('网关正在安全卸载'))
  if (resume && cliClients.get(resume)?.readyState === WebSocket.OPEN) return Promise.resolve(resume)
  if (resume && webSessions.has(resume)) {
    const existing = webSessions.get(resume)
    if (existing && webSessionEntryAlive(resume)) {
      existing.lastActive = Date.now()
      return waitForReconnection(resume)
    }
    if (existing) {
      console.log(`[gateway] wsession: 复用检查发现死记录，清理后走恢复 spawn sid=${resume}`)
      webSessions.delete(resume)
      persistWebSessions()
    }
  }
  const lastReg = resume ? cliRegisterAt.get(resume) : undefined
  if (resume && lastReg && Date.now() - lastReg < CLI_RECENT_REGISTER_MS && isPidAlive(cliPids.get(resume) ?? 0)) {
    console.log(`[gateway] wsession: 近期注册痕迹（${Date.now() - lastReg}ms 前），复用活进程不 spawn sid=${resume}`)
    return waitForReconnection(resume)
  }
  const sid = resume ?? sidForNew ?? randomUUID()
  const { cwd, projectLabel } = location
  const startedAt = Date.now()
  return launchOnce(sid, async () => {
    const args = resume ? ['--resume', resume] : ['--session-id', sid]
    const optModel = opts?.model?.trim()
    const storedLaunch = resume ? sessionModelLaunch.get(sid) : undefined
    const launchModel = optModel || storedLaunch?.model
    // 供应商与模型成对：显式传入优先；resume 且无显式模型时沿用启动表里的供应商（旧表无该字段 = 不传）。
    const launchProvider = launchModel
      ? optModel
        ? opts?.provider?.trim() || undefined
        : storedLaunch?.provider
      : undefined
    if (launchModel) args.push('--model', launchModel)
    // 首页选的权限模式：随启动参数固化（会话从出生即带该模式；不走事后补投，避免注册竞速）。
    const launchPermissionMode = opts?.permissionMode?.trim()
    if (launchPermissionMode) args.push('--permission-mode', launchPermissionMode)
    // 仅新建会话选了跳过权限时才携带该开关（放行 bypass 可用性）；普通会话与中途切换不携带。
    if (launchPermissionMode === 'bypassPermissions') args.push('--allow-dangerously-skip-permissions')
    // 全局根（无项目）会话启用 KAIROS 常驻助手；项目会话保持经典一问一答。
    if (feature('KAIROS') && resolve(cwd) === resolve(getPortableRoot())) {
      args.push('--assistant')
    }
    const exe = await prepareExe(cwd)
    if (cliClients.get(sid)?.readyState === WebSocket.OPEN) return sid
    const preparedAt = Date.now()
    const gwUrl = `http://127.0.0.1:${gwState.currentPort}`
    console.log(
      `[gateway] wsession: spawn 开始 resume=${resume ?? '新建'} sid=${sid} project=${projectLabel ?? '(笔/全局根)'} model=${launchModel ?? '(默认)'} provider=${launchProvider ?? '(默认)'} exe=${exe} cwd=${cwd}`,
    )
    // resume 不得继承任何残留供应商：显式清掉后再按本次启动表决定是否注入。
    const childEnv: NodeJS.ProcessEnv = { ...process.env, FLOIRA_GATEWAY: gwUrl, FLORIA_IN_WT: '1' }
    delete childEnv.FLORIA_SESSION_PROVIDER
    if (launchProvider) childEnv.FLORIA_SESSION_PROVIDER = launchProvider
    const child = spawn('wt.exe', ['-w', 'last', 'nt', '-d', cwd, exe, ...args], { env: childEnv, stdio: 'ignore' })
    const launchedAt = Date.now()
    await waitForCli(sid, 20_000, child)
    const readyAt = Date.now()
    console.log(`[gateway] wsession: 注册成功 sid=${sid} 耗时=${(readyAt - startedAt) / 1000}s prepareMs=${preparedAt - startedAt} spawnMs=${launchedAt - preparedAt} registerMs=${readyAt - launchedAt}`)
    return sid
  })
}

export function gracefulStopCli(sid: string, pid: number | undefined): void {
  const sock = cliClients.get(sid)
  if (sock) {
    try {
      sock.send(JSON.stringify({ type: 'shutdown' }))
    } catch {
      /* 断开忽略，走兜底 */
    }
  }
  if (pid && isPidAlive(pid)) {
    setTimeout(() => {
      if (isPidAlive(pid)) killTreeExcept(pid, process.pid)
    }, 3000)
  }
}

export function stopWebSession(sessionId: string): boolean {
  const p = webSessions.get(sessionId)
  if (!p) return false
  webSessions.delete(sessionId)
  persistWebSessions()
  gracefulStopCli(sessionId, p.pid)
  return true
}

export function collectEjectSessions(): EjectTarget[] {
  const sids = new Set<string>([...cliClients.keys(), ...webSessions.keys()])
  return [...sids].map((sessionId) => ({
    sessionId,
    pid: webSessions.get(sessionId)?.pid ?? cliPids.get(sessionId) ?? sessionActivity.get(sessionId)?.pid,
  }))
}

export function beginSafeEject(): { sessions: EjectTarget[]; backends: string[] } | null {
  if (gwState.ejecting) return null
  gwState.ejecting = true
  gwState.gatewayStopping = true
  const sessions = collectEjectSessions()
  const registry = readBackendRegistry()
  const backends = [...new Set([...backendProcesses.keys(), ...Object.keys(registry)])]
  for (const sock of cliClients.values()) {
    try {
      sock.send(JSON.stringify({ type: 'shutdown' }))
    } catch {
      /* 断开忽略，走树杀兜底 */
    }
  }
  void (async () => {
    const deadline = Date.now() + 4000
    while (Date.now() < deadline && cliClients.size > 0) {
      await new Promise((r) => setTimeout(r, 100))
    }
    for (const t of sessions) {
      if (!t.pid || !isPidAlive(t.pid)) continue
      try {
        killTreeExcept(t.pid, process.pid)
      } catch (e) {
        console.warn(`[gateway] eject: 会话 ${t.sessionId} 树杀失败: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    for (const label of [...backendProcesses.keys()]) {
      try {
        killBackend(label)
      } catch {
        /* 单个失败不阻塞卸载 */
      }
    }
    for (const rec of Object.values(registry)) {
      if (rec.pid > 0 && isPidAlive(rec.pid)) {
        try {
          killTree(rec.pid)
        } catch {
          /* 忽略 */
        }
      }
    }
    persistBackendRegistry()
    console.log(
      `[gateway] 安全卸载完成：会话 ${sessions.length} 个、卡片后端 ${backends.length} 个已停，网关退出`,
    )
    triggerStopLocalGateway()
    process.exit(0)
  })()
  return { sessions, backends }
}

export function reclaimIdleWebSessions(): void {
  let changed = false
  for (const [sid] of [...webSessions]) {
    if (webSessionEntryAlive(sid)) continue
    console.log(`[gateway] web 会话 ${sid} CLI 进程已退出，清理运行注册`)
    webSessions.delete(sid)
    changed = true
  }
  if (changed) persistWebSessions()
}

export function scheduleReclaim(): void {
  if (!ENABLE_IDLE_RECLAIM || gwState.reclaimTimer) return
  gwState.reclaimTimer = setInterval(() => {
    reclaimIdleBackends()
    reclaimIdleWebSessions()
  }, 60 * 1000)
  gwState.reclaimTimer.unref?.()
}
