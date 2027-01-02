// Web.exe 双击入口：启动/复用同工作区网关并打开一次 Web 页面，不弹终端。
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gatewayRoot } from './envUtils.js'
import { runGateway } from './gatewayHost.js'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function gatewayHealth(port: number): Promise<{ ok: boolean; boot: number } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/gateway/health`, { signal: AbortSignal.timeout(1200) })
    if (!res.ok) return null
    const data = await res.json() as { ok?: boolean; mode?: string; boot?: number }
    if (data.ok !== true || data.mode !== 'gateway') return null
    return { ok: true, boot: Number(data.boot || 0) }
  } catch {
    return null
  }
}

async function workspaceTokenValid(root: string, port: number): Promise<boolean> {
  let token = ''
  try {
    token = readFileSync(join(root, '.claude', 'gateway', 'token'), 'utf8').trim()
  } catch {
    return false
  }
  if (!token) return false
  try {
    const res = await fetch(`http://127.0.0.1:${port}/gateway/diagnostics?token=${encodeURIComponent(token)}`, {
      signal: AbortSignal.timeout(1500),
      redirect: 'manual',
    })
    return res.status === 200
  } catch {
    return false
  }
}

function openBrowser(url: string): boolean {
  const browser = process.env.BROWSER?.trim()
  const cmd = browser
    ? [browser, [url]]
    : process.platform === 'win32'
      ? ['rundll32', ['url,OpenURL', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  try {
    const child = spawn(cmd[0], cmd[1] as string[], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    return true
  } catch {
    return false
  }
}

async function openWebOnce(root: string, port: number, boot: number): Promise<string | null> {
  const dir = join(root, '.claude', 'gateway')
  const lock = join(dir, 'web-open.lock')
  const started = Date.now()
  while (true) {
    try {
      mkdirSync(lock)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) { rmSync(lock, { recursive: true, force: true }); continue }
      } catch { /* retry */ }
      if (Date.now() - started > 3000) return null
      await sleep(30)
    }
  }
  try {
    const url = `http://127.0.0.1:${port}/`
    const marker = join(dir, 'web-opened')
    const key = `${port}:${boot}`
    try {
      if (readFileSync(marker, 'utf8').trim() === key) return null
    } catch { /* no marker */ }
    if (!openBrowser(url)) return null
    const tmp = join(dir, `.web-opened.${process.pid}.tmp`)
    writeFileSync(tmp, key)
    try { renameSync(tmp, marker) } catch { rmSync(tmp, { force: true }) }
    return url
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
}

export async function launchWeb(): Promise<number> {
  let root: string
  try {
    root = gatewayRoot()
  } catch {
    return 1
  }
  const rawPort = Number(process.env.GATEWAY_PORT || 8124)
  const port = Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 8124
  const host = process.env.GATEWAY_HOST?.trim() || '127.0.0.1'
  const existing = await gatewayHealth(port)
  if (existing) {
    if (!(await workspaceTokenValid(root, port))) return 1
    await openWebOnce(root, port, existing.boot)
    return 0
  }
  let settled = false
  const gateway = runGateway(['start', '--host', host, '--port', String(port)], { quiet: true })
    .then(code => { settled = true; return code })
    .catch(() => { settled = true; return 1 })
  const deadline = Date.now() + 25_000
  let health: { ok: boolean; boot: number } | null = null
  while (Date.now() < deadline) {
    health = await gatewayHealth(port)
    if (health || settled) break
    await sleep(150)
  }
  if (!health && !settled) health = await gatewayHealth(port)
  if (health && await workspaceTokenValid(root, port)) await openWebOnce(root, port, health.boot)
  return await gateway
}
