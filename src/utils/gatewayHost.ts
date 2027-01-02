// CLI adapter only. All HTTP, WS, SSE and session routing lives in SubPj2/WebInRust.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, statSync, truncateSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { gatewayRoot, getRuntimeLogsDir } from './envUtils.js'
import { payload, sha256, sidecar, moli, moliHash } from './gatewayPayload.js'

function executable(dir: string): string {
  const external = process.env.FLORIA_GATEWAY_EXE?.trim()
  if (external) return resolve(external)
  if (!sha256) return resolve(import.meta.dir, '../../../.tool/build/gateway/release/floria-gateway.exe')
  return materialize(dir, 'floria-gateway.exe', payload, sha256, sidecar)
}

export function materialize(dir: string, name: string, source: string, hash: string, sibling = ''): string {
  const start = performance.now()
  const file = sibling
    ? join(dirname(process.execPath), sibling)
    : join(dir, 'bin', hash, name)
  if (!sibling) {
    for (const path of [dir, join(dir, 'bin'), dirname(file), file]) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('Linked payload cache: ' + path)
      }
    }
  }
  const extract = !sibling && !existsSync(file)
  if (extract) {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = file + '.' + randomUUID() + '.part'
    writeFileSync(tmp, readFileSync(source), { flag: 'wx', mode: 0o700 })
    try {
      linkSync(tmp, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    } finally {
      unlinkSync(tmp)
    }
  }
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== hash)
    throw new Error(name + ' checksum mismatch')
  if (process.env.FLORIA_GATEWAY_TIMING)
    console.error('payload extract=' + extract + ' micros=' + Math.round((performance.now() - start) * 1000))
  return file
}

export async function runGateway(args: string[], opts: { quiet?: boolean } = {}): Promise<number> {
  const root = gatewayRoot()
  const dir = join(root, '.claude', 'gateway')
  const cache = join(root, '.claude', 'cache')
  const env = { ...process.env }
  delete env.FLORIA_PORTABLE_ROOT
  env.CLAUDE_CONFIG_DIR = join(root, '.claude')
  // This process hosts the engine card. Suppress a second source-mode host in the child.
  delete env.FLORIA_HOST_BUN
  delete env.FLORIA_BROWSER_HOST
  if (args.some(a => a === '--engine' || (a.startsWith('--engine=') && a !== '--engine=ts')))
    throw new Error('This executable hosts TS. Start claw.exe --gateway for Rust.')
  env.FLORIA_ENGINE = 'ts'
  delete env.CLAW_CONFIG_HOME
  // 网关显式持有会话宿主与启动模式：本 Web 宿主的 --session-worker 内部执行入口。
  env.FLORIA_SESSION_HOST = process.execPath
  env.FLORIA_SESSION_MODE = 'worker'
  if (sha256 && !env.FLORIA_USAGE_CLI) env.FLORIA_USAGE_CLI = process.execPath
  const exe = executable(cache)
  if (resolve(exe).toLowerCase() === process.execPath.toLowerCase())
    throw new Error('FLORIA_GATEWAY_EXE must point to the independent gateway')
  let logFd: number | null = null
  if (opts.quiet) {
    try {
      const p = join(getRuntimeLogsDir(), 'gateway.log')
      mkdirSync(dirname(p), { recursive: true })
      const old = statSync(p, { throwIfNoEntry: false })
      if (old && old.size > 5 * 1024 * 1024) truncateSync(p, 0)
      logFd = openSync(p, 'a')
    } catch {
      logFd = null
    }
  }
  const child = spawn(exe, args, {
    env, windowsHide: true,
    stdio: ['ignore', 'pipe', opts.quiet ? (logFd ?? 'ignore') : 'inherit'],
  })
  let engine: typeof import('../browser/engineHost.js') | undefined
  let output = ''
  let listening = false
  child.stdout.on('data', (chunk: Buffer) => {
    if (opts.quiet) {
      if (logFd !== null) try { writeSync(logFd, chunk) } catch { /* ignore */ }
    } else process.stdout.write(chunk)
    if (listening || env.FLORIA_ENGINE_HOST === '0') return
    output += chunk.toString('utf8')
    if (!output.includes('本机入口')) return
    listening = true
    void import('../browser/engineHost.js').then(host => {
      if (child.exitCode !== null || child.signalCode) return
      if (moliHash && !process.env.FLORIA_ENGINE_EXE?.trim())
        process.env.FLORIA_ENGINE_EXE = materialize(cache, 'moli.exe', moli, moliHash)
      engine = host
      host.startEngineHost({
        root, port: Number(readFileSync(join(dir, 'port'), 'utf8')),
        token: readFileSync(join(dir, 'token'), 'utf8').trim(),
      })
    }).catch(error => { if (!opts.quiet) console.error('Browser host unavailable', error?.message) })
  })
  const stop = () => { if (child.exitCode === null) child.kill() }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    return await new Promise<number>((ok, fail) => {
      child.once('error', fail)
      child.once('exit', code => ok(code ?? 1))
    })
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    child.stdout.destroy()
    engine?.stopEngineHost()
    if (logFd !== null) try { closeSync(logFd) } catch { /* ignore */ }
  }
}
