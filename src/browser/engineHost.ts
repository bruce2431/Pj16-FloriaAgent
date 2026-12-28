/**
 * engineHost.ts —— 纯 Web 引擎宿主：拉起 moli 子进程并经 `/ws` card-caps 向本网关登记 `@engine` 卡。
 * 不嵌入引擎：moli 是独立子进程；驱动库（`src/browser/engine/index.mjs`）只走 CDP。
 * 无桌面壳场景（网关 + 浏览器）由本模块提供引擎；桌面壳另行拉起自己的引擎时以最新登记的持卡连接为准。
 * 关闭：环境变量 `FLORIA_ENGINE_HOST=0`；无 `<便携根>/.tools/moli/moli.exe` 时静默跳过。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { WebSocket } from 'ws'
import { createEngine } from './engine/index.mjs'

const HOST = '127.0.0.1'
const PORT_START = 9300
const PORT_COUNT = 100
const READY_TIMEOUT_MS = 15_000
const RESTART_DELAY_MS = 2_000
const WS_RECONNECT_MS = 2_000
const ENGINE_NS = 'floria-engine-browser'
export const ENGINE_CARD_CMDS = [
  'state', 'open', 'close',
  'tab.list', 'tab.create', 'tab.close', 'tab.activate',
  'space.list', 'space.close',
  'page.navigate', 'page.back', 'page.forward', 'page.reload', 'page.viewport', 'page.state',
  'page.snapshot', 'page.screenshot', 'page.frame',
  'input.mouse', 'input.key',
  'page.click', 'page.hover', 'page.fill', 'page.press', 'page.select', 'page.drag', 'page.scroll',
  'page.wait', 'page.evaluate', 'page.dialog', 'page.cdp',
]

let child: ChildProcess | null = null
let driver: any = null
let cardWs: WebSocket | null = null
let enginePort = 0
let profileDir = ''
let gatewayPort = 0
let gatewayToken = ''
let portableRoot = ''
let instanceId = ''
let started = false
let stopping = false
let startPromise: Promise<void> | null = null
let restartTimer: ReturnType<typeof setTimeout> | null = null
let wsTimer: ReturnType<typeof setTimeout> | null = null

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const logInfo = (msg: string) => console.log(`[engine-host] ${msg}`)
const logWarn = (msg: string) => console.warn(`[engine-host] ${msg}`)

function resolveExePath(root: string): string | null {
  const env = process.env.FLORIA_ENGINE_EXE
  if (env && existsSync(env)) return env
  const candidate = join(root, '.tools', 'moli', 'moli.exe')
  return existsSync(candidate) ? candidate : null
}

function probeFreePort(): Promise<number | null> {
  return new Promise((resolve) => {
    const tryPort = (port: number, remaining: number): void => {
      if (remaining <= 0) { resolve(null); return }
      const srv = createServer()
      srv.once('error', () => { tryPort(port + 1, remaining - 1) })
      srv.listen(port, HOST, () => { srv.close(() => resolve(port)) })
    }
    tryPort(PORT_START, PORT_COUNT)
  })
}

async function probeVersion(port: number, timeoutMs = 1200): Promise<any | null> {
  try {
    const res = await fetch(`http://${HOST}:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

async function waitVersion(port: number): Promise<any | null> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline && !stopping) {
    const info = await probeVersion(port)
    if (info) return info
    await sleep(150)
  }
  return null
}

export function startEngineHost(opts: { root: string; port: number; token: string }): void {
  if (process.env.FLORIA_ENGINE_HOST === '0') return
  if (started || startPromise) return
  const exePath = resolveExePath(opts.root)
  if (!exePath) {
    logInfo('未找到 .tools/moli/moli.exe，跳过引擎宿主')
    return
  }
  portableRoot = opts.root
  gatewayPort = opts.port
  gatewayToken = opts.token
  instanceId = `engine-${process.pid}`
  stopping = false
  started = true
  startPromise = runEngineHost(exePath, opts.root).finally(() => { startPromise = null })
}

async function runEngineHost(exePath: string, root: string): Promise<void> {
  try {
    profileDir = join(root, '.claude', 'engine', 'profile')
    try { mkdirSync(profileDir, { recursive: true }) } catch { /* 忽略 */ }
    const port = await probeFreePort()
    if (!port) { logWarn('无可用引擎端口（9300-9399）'); started = false; return }
    enginePort = port
    const args = [
      'serve', '--lazy', '--resource', '--screencast-interval-ms', '100',
      '--host', HOST, '-p', String(port), '-P', profileDir,
    ]
    logInfo(`启动 moli：${exePath} serve -p ${port}`)
    const proc = spawn(exePath, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] })
    child = proc
    proc.once('exit', (code) => {
      if (child !== proc) return
      child = null
      closeCardSocket()
      const oldDriver = driver
      driver = null
      if (oldDriver && typeof oldDriver.dispose === 'function') {
        try { void oldDriver.dispose() } catch { /* 忽略 */ }
      }
      if (stopping) return
      logWarn(`moli 退出（code=${code}），${RESTART_DELAY_MS}ms 后重启`)
      scheduleRestart()
    })
    const version = await waitVersion(port)
    if (!version) {
      logWarn('引擎就绪超时（/json/version 未响应）')
      try { proc.kill() } catch { /* 忽略 */ }
      return
    }
    const cdpUrl = String(version.webSocketDebuggerUrl || `ws://${HOST}:${port}/devtools/browser`)
    try {
      driver = await createEngine({ exePath, port, profileDir, cdpUrl, pid: proc.pid })
    } catch (error) {
      logWarn(`驱动加载失败：${(error as Error)?.message || error}`)
      try { proc.kill() } catch { /* 忽略 */ }
      return
    }
    logInfo(`引擎就绪：${String(version.Browser || 'moli')} 127.0.0.1:${port}`)
    connectCardSocket()
  } catch (error) {
    logWarn(`引擎宿主启动失败：${(error as Error)?.message || error}`)
  }
}

function scheduleRestart(): void {
  if (stopping || restartTimer) return
  restartTimer = setTimeout(() => {
    restartTimer = null
    if (stopping || !started) return
    const exePath = resolveExePath(portableRoot)
    if (exePath) void runEngineHost(exePath, portableRoot)
  }, RESTART_DELAY_MS)
}

function connectCardSocket(): void {
  if (stopping || !started) return
  const url = `ws://${HOST}:${gatewayPort}/ws?token=${encodeURIComponent(gatewayToken)}`
  let ws: WebSocket
  try {
    ws = new WebSocket(url)
  } catch (error) {
    logWarn(`卡片 WS 连接失败：${(error as Error)?.message || error}`)
    scheduleWsReconnect()
    return
  }
  cardWs = ws
  ws.on('open', () => {
    if (cardWs !== ws) return
    try {
      ws.send(JSON.stringify({
        type: 'card-caps',
        caps: [{ instanceId, label: '@engine', kind: 'engine', ns: ENGINE_NS, cmds: ENGINE_CARD_CMDS, ready: !!driver }],
      }))
    } catch { /* 忽略 */ }
  })
  ws.on('message', (raw) => {
    if (cardWs !== ws) return
    let msg: any
    try { msg = JSON.parse(String(raw)) } catch { return }
    if (!msg || msg.type !== 'card-call') return
    void dispatchCardCall(ws, msg)
  })
  const onGone = () => {
    if (cardWs !== ws) return
    cardWs = null
    if (!stopping && started) scheduleWsReconnect()
  }
  ws.on('close', onGone)
  ws.on('error', () => { /* close 统一重连 */ })
}

function scheduleWsReconnect(): void {
  if (stopping || wsTimer) return
  wsTimer = setTimeout(() => {
    wsTimer = null
    if (stopping || !started) return
    if (driver) connectCardSocket()
  }, WS_RECONNECT_MS)
}

function closeCardSocket(): void {
  if (wsTimer) { clearTimeout(wsTimer); wsTimer = null }
  const ws = cardWs
  cardWs = null
  if (ws) { try { ws.close() } catch { /* 忽略 */ } }
}

async function dispatchCardCall(ws: WebSocket, msg: any): Promise<void> {
  const callId = msg.callId
  const target = typeof msg.target === 'string'
    ? msg.target
    : (msg.target && (msg.target.instanceId || msg.target.label || msg.target.ns)) || ''
  const reply = (payload: Record<string, unknown>) => {
    try { ws.send(JSON.stringify({ type: 'card-result', callId, ...payload })) } catch { /* 忽略 */ }
  }
  if (target && target !== instanceId && target !== '@engine' && target !== ENGINE_NS) {
    reply({ ok: false, error: 'E_NO_TAB: 目标卡不匹配' })
    return
  }
  if (!driver) {
    reply({ ok: false, error: 'E_ENGINE_DOWN: 引擎未就绪' })
    return
  }
  try {
    const res = await driver.call(String(msg.cmd || ''), msg.args && typeof msg.args === 'object' ? msg.args : {})
    if (res && res.ok === true) reply({ ok: true, result: res.result })
    else {
      const err = res && res.error
      const text = err && typeof err === 'object' ? `${err.code || 'E_INTERNAL'}: ${err.message || '引擎错误'}` : String(err || 'E_INTERNAL: 引擎错误')
      reply({ ok: false, error: text })
    }
  } catch (error) {
    reply({ ok: false, error: `E_INTERNAL: ${(error as Error)?.message || error}` })
  }
}

export function stopEngineHost(): void {
  stopping = true
  started = false
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
  closeCardSocket()
  const oldDriver = driver
  driver = null
  if (oldDriver && typeof oldDriver.dispose === 'function') {
    try { void oldDriver.dispose() } catch { /* 忽略 */ }
  }
  const proc = child
  child = null
  if (proc) { try { proc.kill() } catch { /* 忽略 */ } }
}
