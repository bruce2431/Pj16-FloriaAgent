import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, statSync, truncateSync } from 'node:fs'
import { request as httpRequest, type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { createConnection as netCreateConnection, createServer as netCreateServer } from 'node:net'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { getPortableRoot } from '../../utils/envUtils.js'
import {
  BACKEND_PORT_BASE,
  BACKEND_PORT_MAX,
  backendProcesses,
  bumpBpEpoch,
  GATEWAY_IDLE_MINUTES,
  gwState,
  persistBackendRegistry,
  readBackendRegistry,
} from '../core/state.js'
import type { BackendCfg, BackendProc } from '../core/types.js'
import { isPidAlive, killTree, sendJson } from '../core/utils.js'
import { readPortsTable, resolvePortForUrl, writePortDeclaration } from './preview.js'

/** 就绪等待窗口：超时不杀进程，保留 launching 状态供后续请求继续等待。 */
export const BACKEND_STARTUP_WAIT_MS = 20_000

const BACKEND_LOG_MAX_BYTES = 5 * 1024 * 1024
const backendPending = new Map<string, Promise<BackendProc>>()
const bpForwardQueues = new Map<string, Promise<void>>()

const PROXY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const srv = netCreateServer()
    srv.once('error', () => done(false))
    srv.once('listening', () => srv.close(() => done(true)))
    srv.listen(port, '127.0.0.1')
  })
}

export function backendReady(port: number, path: string, timeoutMs = 2000): Promise<boolean> {
  return new Promise((done) => {
    let finished = false
    const finish = (ok: boolean) => {
      if (finished) return
      finished = true
      try {
        sock.destroy()
      } catch {
        /* 忽略 */
      }
      done(ok)
    }
    const sock = netCreateConnection({ host: '127.0.0.1', port })
    let buf = ''
    sock.on('connect', () => {
      sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
    })
    sock.on('data', (d) => {
      buf += d.toString('latin1')
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(buf)
      // 任意有效 HTTP 应答（<500）都证明服务已开始监听；302/401/403 不再误判未就绪。
      if (m) finish(Number(m[1]) < 500)
    })
    sock.on('error', () => finish(false))
    sock.on('close', () => finish(false))
    sock.setTimeout(timeoutMs, () => finish(false))
  })
}

/** 端口是否已能建立 TCP 连接（代理前轻量探活，不依赖 readyPath）。 */
export function backendListening(port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((done) => {
    let finished = false
    const finish = (ok: boolean) => {
      if (finished) return
      finished = true
      try {
        sock.destroy()
      } catch {
        /* 忽略 */
      }
      done(ok)
    }
    const sock = netCreateConnection({ host: '127.0.0.1', port })
    sock.on('connect', () => finish(true))
    sock.on('error', () => finish(false))
    sock.on('close', () => finish(false))
    sock.setTimeout(timeoutMs, () => finish(false))
  })
}

async function allocBackendPort(exclude?: number, reserved?: Set<number>): Promise<number> {
  for (let p = BACKEND_PORT_BASE; p < BACKEND_PORT_MAX; p++) {
    if (p === exclude || reserved?.has(p)) continue
    if (await portFree(p)) return p
  }
  return 0
}

const portResolveQueues = new Map<string, Promise<number>>()

/** 按项目 ports.json 解析固定端口：已声明直接用；未声明则用 cfg 端口或分配一个并回写端口表。 */
export function resolveFixedBackendPort(
  previewDir: string,
  urlPath: string,
  cfgPort: number,
  registryKey?: string,
): Promise<number> {
  // 同项目串行：读表→分配→写表不能并发交错，否则两个 launch 会写出不同端口并互相覆盖。
  const queueKey = resolve(previewDir)
  const prev = portResolveQueues.get(queueKey) ?? Promise.resolve(0)
  const next = prev.catch(() => 0).then(() => doResolveFixedBackendPort(previewDir, urlPath, cfgPort, registryKey))
  portResolveQueues.set(queueKey, next)
  const cleanup = () => {
    if (portResolveQueues.get(queueKey) === next) portResolveQueues.delete(queueKey)
  }
  next.then(cleanup, cleanup)
  return next
}

async function doResolveFixedBackendPort(
  previewDir: string,
  urlPath: string,
  cfgPort: number,
  registryKey?: string,
): Promise<number> {
  const declared = resolvePortForUrl(previewDir, urlPath)
  if (declared > 0) return declared
  if (cfgPort > 0) {
    writePortDeclaration(previewDir, urlPath, cfgPort)
    return cfgPort
  }
  const registry = readBackendRegistry()
  const own = registryKey ? registry[registryKey] : undefined
  if (own && own.port > 0) {
    const ownedByOther = Object.entries(registry).some(([k, r]) => k !== registryKey && r && r.port === own.port)
    if (!ownedByOther) {
      writePortDeclaration(previewDir, urlPath, own.port)
      return own.port
    }
  }
  const reserved = new Set<number>(Object.values(readPortsTable(previewDir)))
  for (const r of Object.values(registry)) {
    if (r && r.port > 0) reserved.add(r.port)
  }
  const port = await allocBackendPort(0, reserved)
  if (!port) throw new Error(`backend ${previewDir}: 无可用固定端口（${BACKEND_PORT_BASE}-${BACKEND_PORT_MAX} 均被占用）`)
  writePortDeclaration(previewDir, urlPath, port)
  return port
}

async function waitPortFree(port: number, maxMs: number): Promise<boolean> {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (await portFree(port)) return true
    await new Promise((r) => setTimeout(r, 150))
  }
  return portFree(port)
}

/** 轮询等待已启动进程就绪；超时不杀进程，保持 launching 供下次继续等待。 */
export async function waitBackendReady(proc: BackendProc, maxMs = 15_000): Promise<boolean> {
  if (proc.state === 'ready' && (await backendReady(proc.port, proc.cfg.readyPath, 1500))) return true
  const deadline = Date.now() + Math.max(0, maxMs)
  while (Date.now() < deadline) {
    if (proc.child && proc.child.exitCode !== null && !(await backendListening(proc.port, 400))) break
    if (await backendReady(proc.port, proc.cfg.readyPath, 500)) {
      proc.state = 'ready'
      proc.lastError = undefined
      proc.pid = listenerPidOnPort(proc.port) || proc.pid
      proc.lastActive = Date.now()
      persistBackendRegistry()
      return true
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  return proc.state === 'ready'
}

function backendLogPath(cfg: BackendCfg): string {
  return join(cfg.previewDir, 'backend.log')
}

function rotateBackendLogIfNeeded(p: string): void {
  try {
    if (existsSync(p) && statSync(p).size > BACKEND_LOG_MAX_BYTES) truncateSync(p, 0)
  } catch {
    /* 忽略 */
  }
}

export function backendProcAlive(p: BackendProc): boolean {
  if (p.pid > 0 && isPidAlive(p.pid)) return true
  return !!p.child && p.child.exitCode === null && !p.child.killed
}

/** 端口实际监听者 pid（netstat；解析失败返回 0） */
function listenerPidOnPort(port: number): number {
  const out = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true, timeout: 3000 }).stdout ?? ''
  const m = new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`, 'm').exec(out)
  return m ? Number(m[1]) : 0
}

const SAME_EXE_ADOPT_WAIT_MS = 5000

function normalizeExePath(p: string): string {
  const s = p.trim().replace(/^"+|"+$/g, '')
  if (!s) return ''
  let abs = resolve(s)
  try {
    abs = realpathSync.native(abs)
  } catch {
    /* 路径不存在时沿用 resolve 结果 */
  }
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** 进程可执行文件路径（Windows 走 CIM，Unix 读 /proc 或 ps；失败返回空串） */
function processExePath(pid: number): string {
  if (pid <= 0) return ''
  if (process.platform === 'win32') {
    const r = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ExecutablePath`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    )
    return (r.stdout ?? '').trim()
  }
  try {
    return realpathSync(`/proc/${pid}/exe`)
  } catch {
    const r = spawnSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', windowsHide: true, timeout: 2000 })
    return (r.stdout ?? '').trim()
  }
}

/** 监听者与后端命令是否同一可执行文件；命令为裸名字时退化为文件名比较。 */
function isSameBackendExe(pid: number, cmd0: string, cwd: string): boolean {
  if (pid <= 0 || !cmd0) return false
  const actual = processExePath(pid)
  if (!actual) return false
  if (isAbsolute(cmd0) || /[\\/]/.test(cmd0)) {
    const target = normalizeExePath(isAbsolute(cmd0) ? cmd0 : resolve(cwd, cmd0))
    return !!target && target === normalizeExePath(actual)
  }
  const base = (p: string) => p.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase()
  return base(actual) === base(cmd0)
}

function backendCmd0(cfg: BackendCfg): string {
  const raw = cfg.cmd[0] ?? ''
  if (!raw) return ''
  const expanded = expandBackendCmdArg(raw, cfg.port, cfg.previewDir)
  return !isAbsolute(expanded) && /[\\/]/.test(expanded) ? resolve(cfg.cwd, expanded) : expanded
}

/** 收养已在监听且与后端同 exe 的进程：等就绪探测通过后登记为本 label 的 ready 进程。 */
async function adoptBackendListener(label: string, cfg: BackendCfg, port: number, pid: number): Promise<BackendProc | null> {
  const deadline = Date.now() + SAME_EXE_ADOPT_WAIT_MS
  let ready = false
  while (Date.now() < deadline) {
    if (gwState.gatewayStopping || !isPidAlive(pid)) break
    if (await backendReady(port, cfg.readyPath, 500)) {
      ready = true
      break
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  if (!ready) return null
  const proc: BackendProc = {
    pid,
    port,
    cfg,
    startedAt: Date.now(),
    lastActive: Date.now(),
    child: null,
    adopted: true,
    state: 'ready',
  }
  backendProcesses.set(label, proc)
  bumpBpEpoch(label)
  persistBackendRegistry()
  console.log(`[gateway] backend ${label}: 收养同 exe 监听者 port=${port} pid=${pid}`)
  return proc
}

function backendRuntimeDirs(): string[] {
  const base = join(getPortableRoot(), '.claude', 'runtime')
  return [join(base, 'python'), join(base, 'python', 'Scripts'), join(base, 'node')]
}

function expandBackendCmdArg(arg: string, port: number, previewDir: string): string {
  if (!arg.includes('{')) return arg
  return arg
    .replaceAll('{port}', String(port))
    .replaceAll('{previewDir}', previewDir)
    .replaceAll('{projectRoot}', resolve(previewDir, '..', '..'))
}

async function doSpawnBackend(label: string, cfg: BackendCfg): Promise<BackendProc> {
  // 其它 label 登记过的端口一律不占，避免 Pj3 没在跑时被 Pj15 抢走其端口。
  const registry = readBackendRegistry()
  const reserved = new Set(
    Object.entries(registry)
      .filter(([l]) => l !== label)
      .map(([, r]) => r.port)
      .filter((p) => p > 0),
  )
  let port = cfg.port > 0 ? cfg.port : await allocBackendPort(0, reserved)
  if (!port) throw new Error(`backend ${label}: 无可用端口（${BACKEND_PORT_BASE}-${BACKEND_PORT_MAX} 均被占用）`)
  const cmd = cfg.cmd.map((a) => expandBackendCmdArg(a, port, cfg.previewDir))
  if (cmd[0] && !isAbsolute(cmd[0]) && /[\\/]/.test(cmd[0])) cmd[0] = resolve(cfg.cwd, cmd[0])
  // 固定端口被占用直接报错，不静默换端口（否则脚本写死端口/外部收藏地址必失败）；
  // 占用者与后端命令是同一可执行文件（手工启动/残留实例）时直接收养，不另起一份。
  if (cfg.port > 0 && !(await portFree(port))) {
    const listenerPid = listenerPidOnPort(port)
    if (listenerPid > 0 && isSameBackendExe(listenerPid, cmd[0] ?? '', cfg.cwd)) {
      const adopted = await adoptBackendListener(label, cfg, port, listenerPid)
      if (adopted) return adopted
      throw new Error(
        `backend ${label}: 固定端口 ${port} 被同可执行文件进程占用（pid=${listenerPid}）但未就绪（${cfg.readyPath}），请检查或结束该进程`,
      )
    }
    if (!(await waitPortFree(port, 1500))) {
      throw new Error(
        `backend ${label}: 固定端口 ${port} 被占用（listener pid=${listenerPidOnPort(port) || '未知'}），不自动换端口；请释放端口或修改 ports.json`,
      )
    }
  }
  const logPath = backendLogPath(cfg)
  rotateBackendLogIfNeeded(logPath)
  mkdirSync(join(logPath, '..'), { recursive: true })
  const logFd = openSync(logPath, 'a')
  const child = spawn(cmd[0], cmd.slice(1), {
    cwd: cfg.cwd,
    env: {
      ...process.env,
      PORT: String(port),
      PATH: [...backendRuntimeDirs(), process.env.PATH ?? ''].filter(Boolean).join(delimiter),
    },
    stdio: ['ignore', logFd, logFd],
    shell: false,
    windowsHide: true,
  })
  let spawnError: Error | null = null
  child.on('error', (e) => {
    spawnError = e
  })
  const proc: BackendProc = {
    pid: child.pid ?? 0,
    port,
    cfg,
    startedAt: Date.now(),
    lastActive: Date.now(),
    child,
    state: 'launching',
  }
  backendProcesses.set(label, proc)
  child.on('exit', (code) => {
    try {
      closeSync(logFd)
    } catch {
      /* 忽略 */
    }
    if (proc.state !== 'ready') {
      proc.state = 'failed'
      proc.lastError = proc.lastError || `启动脚本已退出（exit=${code ?? '?'}）`
      if (backendProcesses.get(label) === proc) {
        backendProcesses.delete(label)
        persistBackendRegistry()
      }
      return
    }
    // 启动器 shim 退出不代表后端消失：真实监听 pid 不同则保留登记，等待按端口收养/回收。
    if (proc.pid === child.pid && backendProcesses.get(label) === proc) {
      backendProcesses.delete(label)
      persistBackendRegistry()
    }
  })
  let ready = false
  const readyDeadline = Date.now() + BACKEND_STARTUP_WAIT_MS
  while (Date.now() < readyDeadline) {
    if (gwState.gatewayStopping || child.exitCode !== null || spawnError) break
    if (await backendReady(port, cfg.readyPath, 500)) {
      ready = true
      break
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  if (spawnError) {
    backendProcesses.delete(label)
    try {
      closeSync(logFd)
    } catch {
      /* 忽略 */
    }
    throw new Error(
      `backend ${label}: 启动失败 ${spawnError.message}（cmd: ${cmd.join(' ')}），详见日志 ${backendLogPath(cfg)}`,
    )
  }
  if (!ready) {
    if (child.exitCode !== null) {
      backendProcesses.delete(label)
      try {
        closeSync(logFd)
      } catch {
        /* 忽略 */
      }
      throw new Error(
        `backend ${label}: 启动脚本提前退出（exit=${child.exitCode}，port=${port}，${cfg.readyPath}），详见日志 ${backendLogPath(cfg)}`,
      )
    }
    // 超时仍在启动：不杀进程，保留 launching；后续请求/重试继续等待端口就绪。
    proc.pid = listenerPidOnPort(port) || proc.pid
    bumpBpEpoch(label)
    persistBackendRegistry()
    console.log(`[gateway] backend ${label}: 启动窗口 ${BACKEND_STARTUP_WAIT_MS}ms 内未就绪，保持 launching（port=${port}）`)
    return proc
  }
  proc.pid = listenerPidOnPort(port) || proc.pid
  proc.state = 'ready'
  // 新进程代次：旧 /backend 票立即失效，必须重新换取。
  bumpBpEpoch(label)
  persistBackendRegistry()
  return proc
}

export async function ensureBackend(label: string, cfg: BackendCfg): Promise<BackendProc> {
  const existing = backendProcesses.get(label)
  if (existing) {
    if (existing.state === 'launching') {
      existing.lastActive = Date.now()
      return existing
    }
    // 健康 = 单次就绪探测（label→port 是唯一事实，端口能应答即可用）。
    if ((existing.port === cfg.port || cfg.port === 0) && (await backendReady(existing.port, cfg.readyPath, 2000))) {
      existing.state = 'ready'
      existing.lastActive = Date.now()
      return existing
    }
    backendProcesses.delete(label)
    persistBackendRegistry()
    if (existing.pid > 0 && isPidAlive(existing.pid)) killTree(existing.pid)
  }
  const registry = readBackendRegistry()
  const rec = registry[label]
  // 端口已登记给其他项目时不收养，避免把别人的后端当成自己。
  const portOwnedByOther = rec ? Object.entries(registry).some(([l, r]) => l !== label && r.port === rec.port) : false
  if (rec && rec.port > 0 && !portOwnedByOther) {
    if (cfg.port > 0 && rec.port !== cfg.port) {
      // 固定端口已变更：旧进程作废，按新端口重启。
      if (rec.pid > 0 && isPidAlive(rec.pid)) killTree(rec.pid)
    } else {
      // 收养 = 端口能应答 ∧ 监听 pid 与登记 pid 一致（探不到 pid 时沿用登记值）；
      // 监听者与后端命令同可执行文件时同样认（手工启动/残留实例），收养监听 pid。
      const ready = await backendReady(rec.port, cfg.readyPath, 2000)
      const listenerPid = ready ? listenerPidOnPort(rec.port) : 0
      const registeredOwned = ready && rec.pid > 0 && (listenerPid === 0 || listenerPid === rec.pid)
      const sameExeOwned =
        ready && !registeredOwned && listenerPid > 0 && isSameBackendExe(listenerPid, backendCmd0(cfg), cfg.cwd)
      if (registeredOwned || sameExeOwned) {
        const adoptPid = registeredOwned ? rec.pid : listenerPid
        if (sameExeOwned && rec.pid > 0 && rec.pid !== listenerPid && isPidAlive(rec.pid)) killTree(rec.pid)
        const proc: BackendProc = {
          pid: adoptPid,
          port: rec.port,
          cfg,
          startedAt: sameExeOwned ? Date.now() : rec.startedAt,
          lastActive: Date.now(),
          child: null,
          adopted: true,
          state: 'ready',
        }
        backendProcesses.set(label, proc)
        persistBackendRegistry()
        console.log(
          `[gateway] backend ${label}: 收养 port=${rec.port} pid=${adoptPid} listener=${listenerPid || '未知'}${sameExeOwned ? '（同 exe 监听者）' : ''}`,
        )
        return proc
      }
      console.log(
        `[gateway] backend ${label}: port=${rec.port} 未就绪或监听者不符（listener=${listenerPid}，登记 pid=${rec.pid}），重启`,
      )
      // 清掉登记的旧进程后再起新进程，避免旧 pid 与旧端口残留。
      if (rec.pid > 0 && isPidAlive(rec.pid)) killTree(rec.pid)
    }
  }
  const pending = backendPending.get(label)
  if (pending) return pending
  const p = doSpawnBackend(label, cfg)
  backendPending.set(label, p)
  try {
    return await p
  } finally {
    backendPending.delete(label)
  }
}

export function killBackend(label: string): void {
  const p = backendProcesses.get(label)
  if (!p) return
  backendProcesses.delete(label)
  bumpBpEpoch(label)
  try {
    p.child?.kill()
  } catch {
    /* 忽略 */
  }
  if (p.pid) killTree(p.pid)
  persistBackendRegistry()
}

function rewriteLocation(loc: string, prefix: string, port: number): string {
  const abs = `http://127.0.0.1:${port}`
  if (loc === abs) return prefix
  if (loc.startsWith(abs + '/')) return prefix + loc.slice(abs.length)
  if (loc.startsWith('/')) return prefix + loc
  return loc
}

function enqueueBpForward(key: string, run: () => Promise<void>): void {
  const prev = bpForwardQueues.get(key) ?? Promise.resolve()
  const next = prev.then(run).catch((e: unknown) => {
    console.log(`[gateway] /backend 转发队列异常: ${e instanceof Error ? e.message : String(e)}`)
  })
  bpForwardQueues.set(key, next)
  void next.then(() => {
    if (bpForwardQueues.get(key) === next) bpForwardQueues.delete(key)
  })
}

export function proxyBackendRequest(
  req: IncomingMessage,
  res: ServerResponse,
  proc: BackendProc,
  prefix: string,
  rawPath: string,
  rawSearch: string,
): void {
  const upHeaders: Record<string, string | string[] | undefined> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase()
    if (PROXY_HOP_HEADERS.has(lk) || lk === 'host' || lk === 'cookie') continue
    upHeaders[k] = v as string | string[] | undefined
  }
  upHeaders.host = `127.0.0.1:${proc.port}`
  const label = prefix.slice('/backend/'.length)
  let receivedBytes = 0
  req.on('data', (c: Buffer) => {
    receivedBytes += c.length
  })
  const contentLen = Number(req.headers['content-length']) || -1
  let upReq: ClientRequest | undefined
  let killed = false
  let gotHeaders = false
  let headerTimer: ReturnType<typeof setTimeout> | null = null
  const killUpstream = (why: string): void => {
    if (killed) return
    killed = true
    if (headerTimer) {
      clearTimeout(headerTimer)
      headerTimer = null
    }
    console.log(
      `[gateway] /backend ${label}${rawPath} 转发中止: ${why} (已收 ${receivedBytes}/${contentLen < 0 ? '?' : contentLen} 字节)`,
    )
    upReq?.destroy()
  }
  req.on('error', () => killUpstream('客户端请求错误'))
  req.on('aborted', () => killUpstream('客户端断开(aborted,body 未收齐)'))
  req.on('close', () => {
    if (req.complete === false) killUpstream('客户端断开(close,body 未收齐)')
  })
  res.on('close', () => {
    if (!res.writableEnded) killUpstream('客户端断开(响应中途)')
  })

  const forward = async (): Promise<void> => {
    if (killed || res.destroyed) return
    const thisReq = httpRequest(
      { host: '127.0.0.1', port: proc.port, method: req.method, path: rawPath + rawSearch, headers: upHeaders },
      (upRes) => {
        gotHeaders = true
        if (headerTimer) {
          clearTimeout(headerTimer)
          headerTimer = null
        }
        const outHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(upRes.headers)) {
          const lk = k.toLowerCase()
          if (PROXY_HOP_HEADERS.has(lk) || lk === 'set-cookie') continue
          outHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '')
        }
        const loc = upRes.headers.location
        if (typeof loc === 'string') outHeaders.location = rewriteLocation(loc, prefix, proc.port)
        else if (Array.isArray(loc) && loc.length > 0) outHeaders.location = rewriteLocation(loc[0], prefix, proc.port)
        res.writeHead(upRes.statusCode ?? 502, outHeaders)
        upRes.pipe(res)
      },
    )
    upReq = thisReq
    // 上游 10s 未返回响应头（进程在但不服务/刚重启）：快速 502，不让浏览器挂到 180s。
    headerTimer = setTimeout(() => {
      if (gotHeaders || killed || res.destroyed) return
      killUpstream('上游 10s 未返回响应头')
      if (!res.headersSent) sendJson(res, 502, { error: 'backend not ready' })
    }, 10_000)
    req.pipe(thisReq)
    thisReq.on('socket', (s) => {
      s.setTimeout(180_000)
      s.on('timeout', () => {
        killUpstream('上游 180s 无数据')
        if (!res.destroyed && !res.headersSent) sendJson(res, 504, { error: 'upstream timeout' })
      })
    })
    thisReq.on('error', () => {
      if (res.destroyed) return
      if (!res.headersSent) sendJson(res, 502, { error: 'backend unreachable' })
      else res.destroy()
    })
  }

  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    enqueueBpForward(prefix, forward)
  } else {
    void forward()
  }
}

export function reclaimIdleBackends(): void {
  const now = Date.now()
  for (const [label, p] of [...backendProcesses]) {
    if (p.state === 'launching') continue
    const idleMs = (p.cfg.idleMinutes ?? GATEWAY_IDLE_MINUTES) * 60 * 1000
    if (now - p.lastActive > idleMs) {
      console.log(`[gateway] backend ${label} 空闲超过 ${p.cfg.idleMinutes ?? GATEWAY_IDLE_MINUTES} 分钟，回收`)
      killBackend(label)
    }
  }
}
