#!/usr/bin/env bun
/**
 * 网关远程重启（换新 exe 的 **AI 侧标准姿势**）—— 模板级可复用件，非一次性脚本。
 *
 * 为什么需要它：`/server restart` 是用户侧斜杠指令，AI 敲不了；而「先杀旧网关、再另起一条
 * 命令 spawn 新 exe」的分步做法必输——两次工具调用之间的空隙里，任一存活 CLI 会话的
 * `ensureGatewayAutoStart`（60s 节流）会用它自己的旧 exe 抢先把 8124 占住，新 exe 绑定失败即退
 * （gateway.err.log 记 `Failed to start server. Is port 8124 in use?`）。
 * 本脚本把「杀 → 起」放进**同一个进程、零间隙**，并循环重试直到端口 holder 就是目标 exe。
 *
 * 另：不要走 `POST /gateway/shutdown`——不带 `?token=` 会返 {"error":"unauthorized"} 且旧网关不死；
 * 本脚本直接 taskkill，等价于 doOff 的兜底分支（doOn 的 spawn 参数与此处一致）。
 *
 * 用法：
 *   bun Floria/scripts/restart-gateway.ts <新exe 绝对路径 | 相对 cwd 的路径 | 裸文件名(相对 exe 所在目录)>
 *   # 例（在项目根执行）：
 *   bun "Floria/scripts/restart-gateway.ts" cli-dev-20261006190944.exe
 *
 * 环境变量：GATEWAY_PORT(默认 8124)
 * 退出码：0 = 端口已被目标 exe 占住；1 = 重试耗尽；2 = 参数/环境错误
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const PORT = Number(process.env.GATEWAY_PORT || 8124)
const MAX_TRY = 8
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// ---- 目标 exe ----
const arg = process.argv[2]
if (!arg) {
  console.error('用法: bun restart-gateway.ts <新exe路径|裸文件名>')
  process.exit(2)
}
let exe = arg
if (!isAbsolute(exe)) {
  const fromCwd = resolve(process.cwd(), exe)
  exe = existsSync(fromCwd) ? fromCwd : resolve(dirname(process.argv[1]), exe)
}
if (!existsSync(exe)) {
  console.error('exe 不存在:', exe)
  process.exit(2)
}
const exeDir = dirname(exe)
const wantName = exe.replace(/\\/g, '/').split('/').pop()!

// ---- 定位网关目录（便携配置根/.claude/gateway）----
// 逐级上溯找 `.claude/gateway` 而不是 `.claude`：项目根自带的 .claude 里没有 gateway 子目录，
// 直接找 .claude 会停错层（token 在**工作区根**那个 .claude/gateway 下）。
function findGatewayDir(start: string): string {
  let d = start
  while (true) {
    const gw = join(d, '.claude', 'gateway')
    if (existsSync(gw)) return gw
    const up = dirname(d)
    if (up === d) break
    d = up
  }
  throw new Error(`未找到 .claude/gateway（从 ${start} 逐级上溯）`)
}
const gwDir = findGatewayDir(exeDir)
const logPath = join(dirname(gwDir), 'runtime', 'logs', 'gateway.log')
const tokenFile = join(gwDir, 'token')
if (!existsSync(tokenFile)) {
  console.error('未找到网关 token:', tokenFile, '（网关从未启动过？）')
  process.exit(2)
}
const token = readFileSync(tokenFile, 'utf8').trim()
console.log(`gateway dir = ${gwDir}`)
console.log(`target exe  = ${exe}`)

// ---- 端口 holder 探测 ----
function ownerPids(): string[] {
  try {
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true })
    const set = new Set<string>()
    for (const line of out.split('\n')) {
      const t = line.trim()
      if (!t.includes(`:${PORT}`) || !t.includes('LISTENING')) continue
      const cols = t.split(/\s+/)
      set.add(cols[cols.length - 1])
    }
    return [...set]
  } catch {
    return []
  }
}
function nameOf(pid: string): string {
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").Name`],
      { encoding: 'utf8', windowsHide: true },
    )
    return out.trim()
  } catch {
    return '(unknown)'
  }
}
async function health(): Promise<string> {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/gateway/health`, { signal: AbortSignal.timeout(3000) })
    return (await res.text()).trim()
  } catch (e) {
    return `(unreachable: ${(e as Error).message})`
  }
}

// ---- 抢端口主循环：杀 + 起 同进程零间隙 ----
for (let i = 1; i <= MAX_TRY; i++) {
  const pids = ownerPids()
  const cur = pids.length ? nameOf(pids[0]) : '(none)'
  console.log(`try${i}: port ${PORT} owner = ${cur}`)
  if (cur === wantName) {
    console.log(`OK 网关已是目标 exe（pid ${pids[0]}）· health ${await health()}`)
    process.exit(0)
  }
  for (const p of pids) {
    try {
      execFileSync('taskkill', ['/F', '/PID', p], { stdio: 'ignore', windowsHide: true })
    } catch {
      /* 单个失败忽略，交给下一轮 */
    }
  }
  await sleep(500) // 等端口真正释放
  mkdirSync(dirname(logPath), { recursive: true })
  const logFd = openSync(logPath, 'a')
  const child = spawn(exe, ['--gateway'], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    cwd: exeDir, // 会话转录/工作目录必须落在 exe 所在目录（项目根）
    windowsHide: true,
    env: { ...process.env, GATEWAY_PORT: String(PORT), GATEWAY_HOST: '0.0.0.0', SERVER_TOKEN: token },
  })
  child.unref()
  console.log(`  spawned pid ${child.pid} → ${wantName}`)
  await sleep(2500)
}
console.error(`失败：${MAX_TRY} 轮内未能让 ${wantName} 占住 ${PORT}（看 ${logPath}）`)
process.exit(1)
