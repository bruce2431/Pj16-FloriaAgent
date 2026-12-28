/**
 * 每日 Token 消耗与花费日历（侧栏热力图数据源，GET /gateway/usage-calendar）。
 * 扫描全部项目转录（含嵌套 subagents/*.jsonl）；compact/service-worker 子转录会复制主会话的
 * assistant 记录，必须**全局按 message.id 去重**（流式拆分记录各字段取最大），否则同一天会被重复计费。
 * 按本地日期汇总 tokens 与 USD 花费：单价按「模型 + 消息时刻峰谷时段」取 resolveModelCost
 * （与 /cost 同一价源），再折当前汇率输出展示币种。
 *
 * 性能：逐文件异步读（不阻塞事件循环）；每文件按 size+mtime 缓存紧凑列式原始记录（LRU 淘汰），
 * 转录追加时只读新增字节（首 64 字节校验确认仍是同一文件）；单价按 模型|峰谷 缓存 60s；
 * 聚合结果 30s TTL 并合并并发请求。
 */
import { Buffer } from 'node:buffer'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getActiveProviderConfig, getSessionProviderName } from './credentials/pool.js'
import type { PricingConfig } from './credentials/types.js'
import { getUsdCnyRate, peakPeriodAt, pricingConfig, resolveModelCost } from './modelPricing.js'
import { SYNTHETIC_MODEL } from './messages.js'


export type UsageCalendarDay = { tokens: number; cost: number }
export type UsageCalendar = { currency: string; days: Record<string, UsageCalendarDay> }

const DAY_WINDOW = 400
const AGG_TTL_MS = 30_000
const RATE_TTL_MS = 60_000
const MAX_FILE_CACHE = 4000
const HEAD_BYTES = 64

type FileData = {
  size: number
  mtimeMs: number
  head: string
  offset: number
  rest: Buffer
  ids: string[]
  input: number[]
  cr: number[]
  cw: number[]
  out: number[]
  web: number[]
  model: number[]
  ts: number[]
  idIndex: Map<string, number>
}
type DayAgg = { tokens: number; costUsd: number }
type CostRates = { input: number; output: number; cacheRead: number; cacheWrite: number; webSearch: number }

const fileCache = new Map<string, FileData>()
let aggCache: { root: string; at: number; byDay: Map<string, DayAgg> } | null = null
let inflight: { root: string; promise: Promise<Map<string, DayAgg>> } | null = null
const rateCache = new Map<string, { at: number; rates: CostRates | null }>()
const modelKeys: string[] = []
const modelIndex = new Map<string, number>()

function internModel(model: string): number {
  let i = modelIndex.get(model)
  if (i === undefined) {
    i = modelKeys.length
    modelKeys.push(model)
    modelIndex.set(model, i)
  }
  return i
}

function costOf(
  model: string,
  input: number,
  cacheRead: number,
  cacheWrite: number,
  output: number,
  webSearch: number,
  ts: number,
  cfg: PricingConfig,
): number {
  const now = Date.now()
  const period = peakPeriodAt(ts || now, cfg)
  const key = `${model}|${period}`
  const hit = rateCache.get(key)
  let rates: CostRates | null
  if (hit && now - hit.at < RATE_TTL_MS) {
    rates = hit.rates
  } else {
    const resolved = resolveModelCost(
      getSessionProviderName(),
      getActiveProviderConfig()?.baseUrl ?? null,
      model,
      { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite },
      ts || now,
    )
    rates = resolved
      ? {
          input: resolved.cost.inputTokens,
          output: resolved.cost.outputTokens,
          cacheRead: resolved.cost.promptCacheReadTokens,
          cacheWrite: resolved.cost.promptCacheWriteTokens,
          webSearch: resolved.cost.webSearchRequests,
        }
      : null
    rateCache.set(key, { at: now, rates })
  }
  if (!rates) return 0
  return (
    (input / 1_000_000) * rates.input +
    (output / 1_000_000) * rates.output +
    (cacheRead / 1_000_000) * rates.cacheRead +
    (cacheWrite / 1_000_000) * rates.cacheWrite +
    webSearch * rates.webSearch
  )
}

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function dayKeyOf(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

async function collectJsonl(dir: string, depth: number, out: string[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.isFile()) {
      if (e.name.endsWith('.jsonl')) out.push(join(dir, e.name))
    } else if (e.isDirectory() && depth > 0) {
      await collectJsonl(join(dir, e.name), depth - 1, out)
    }
  }
}

function newFileData(): FileData {
  return {
    size: 0,
    mtimeMs: 0,
    head: '',
    offset: 0,
    rest: Buffer.alloc(0),
    ids: [],
    input: [],
    cr: [],
    cw: [],
    out: [],
    web: [],
    model: [],
    ts: [],
    idIndex: new Map(),
  }
}

function resetFileData(fd: FileData): void {
  fd.offset = 0
  fd.rest = Buffer.alloc(0)
  fd.ids.length = 0
  fd.input.length = 0
  fd.cr.length = 0
  fd.cw.length = 0
  fd.out.length = 0
  fd.web.length = 0
  fd.model.length = 0
  fd.ts.length = 0
  fd.idIndex.clear()
}

/** 解析一段完整行（换行已剥离）进文件数据（同 id 覆盖为各字段最大值）。 */
function consumeLine(fd: FileData, line: string): void {
  if (!line.includes('"assistant"')) return
  let o: Record<string, unknown>
  try {
    o = JSON.parse(line) as Record<string, unknown>
  } catch {
    return
  }
  if (!o || o.type !== 'assistant') return
  const msg = o.message as Record<string, unknown> | undefined
  const u = msg?.usage as Record<string, unknown> | undefined
  if (!msg || !u || typeof u !== 'object') return
  const model = typeof msg.model === 'string' ? msg.model : ''
  if (!model || model === SYNTHETIC_MODEL) return
  const input = Number(u.input_tokens) || 0
  const cr = Number(u.cache_read_input_tokens) || 0
  const cw = Number(u.cache_creation_input_tokens) || 0
  const out = Number(u.output_tokens) || 0
  const web = Number((u.server_tool_use as { web_search_requests?: unknown } | undefined)?.web_search_requests) || 0
  if (input + cr + cw + out <= 0) return
  const id = typeof msg.id === 'string' && msg.id ? msg.id : ''
  if (!id) return
  const parsedTs = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
  const ts = Number.isFinite(parsedTs) ? parsedTs : 0
  const m = internModel(model)
  const idx = fd.idIndex.get(id)
  if (idx !== undefined) {
    if (input > fd.input[idx]!) fd.input[idx] = input
    if (cr > fd.cr[idx]!) fd.cr[idx] = cr
    if (cw > fd.cw[idx]!) fd.cw[idx] = cw
    if (out > fd.out[idx]!) fd.out[idx] = out
    if (web > fd.web[idx]!) fd.web[idx] = web
    if (!fd.ts[idx] && ts) fd.ts[idx] = ts
    return
  }
  const i = fd.ids.length
  fd.ids.push(id)
  fd.input.push(input)
  fd.cr.push(cr)
  fd.cw.push(cw)
  fd.out.push(out)
  fd.web.push(web)
  fd.model.push(m)
  fd.ts.push(ts)
  fd.idIndex.set(id, i)
}

/** 喂一段字节流：按 0x0A 切完整行（整块一次解码，避免逐行 toString），尾部不完整字节留在 fd.rest。 */
function feedBuffer(fd: FileData, chunk: Buffer): void {
  const buf = fd.rest.length ? Buffer.concat([fd.rest, chunk]) : chunk
  const lastNl = buf.lastIndexOf(10)
  if (lastNl === -1) {
    fd.rest = Buffer.from(buf)
    return
  }
  const text = buf.toString('utf8', 0, lastNl + 1)
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line) consumeLine(fd, line)
  }
  fd.rest = lastNl + 1 >= buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(lastNl + 1))
}

async function readRange(file: string, start: number, end: number): Promise<Buffer> {
  const len = end - start
  if (len <= 0) return Buffer.alloc(0)
  const fh = await open(file, 'r')
  try {
    const buf = Buffer.alloc(len)
    let done = 0
    while (done < len) {
      const { bytesRead } = await fh.read(buf, done, len - done, start + done)
      if (!bytesRead) break
      done += bytesRead
    }
    return done === len ? buf : buf.subarray(0, done)
  } finally {
    await fh.close()
  }
}

/** 取文件数据（复用缓存；追加时只读新增字节；重写/截断走全量重解析）。 */
async function aggregateFile(file: string, cutoffMs: number): Promise<FileData | null> {
  let st
  try {
    st = await stat(file)
  } catch {
    return null
  }
  // 窗口外的旧转录文件不再读取（文件整体早于窗口起点）。
  if (st.mtimeMs < cutoffMs && !fileCache.has(file)) return null
  let fd = fileCache.get(file)
  if (fd) {
    // LRU 触达
    fileCache.delete(file)
    fileCache.set(file, fd)
  }
  if (fd && fd.size === st.size && fd.mtimeMs === st.mtimeMs) return fd

  if (fd && st.size > fd.size) {
    // 追加：首 64 字节未变即认为是同一文件（防同名重写），只读 fd.offset 之后的新字节。
    let headOk = true
    try {
      const headBuf = await readRange(file, 0, Math.min(HEAD_BYTES, fd.size))
      headOk = headBuf.toString('utf8') === fd.head
    } catch {
      headOk = false
    }
    if (headOk) {
      try {
        const added = await readRange(file, fd.offset, st.size)
        feedBuffer(fd, added)
        fd.offset += added.length
        fd.size = st.size
        fd.mtimeMs = st.mtimeMs
        return fd
      } catch {
        /* 回退全量重解析 */
      }
    }
  }

  // 新文件 / 被截断 / 被重写：全量重解析。
  if (!fd) {
    fd = newFileData()
  } else {
    resetFileData(fd)
  }
  let whole: Buffer
  try {
    whole = await readFile(file)
  } catch {
    return null
  }
  fd.head = whole.subarray(0, Math.min(HEAD_BYTES, whole.length)).toString('utf8')
  feedBuffer(fd, whole)
  fd.offset = whole.length
  fd.size = st.size
  fd.mtimeMs = st.mtimeMs
  fileCache.set(file, fd)
  if (fileCache.size > MAX_FILE_CACHE) {
    const oldest = fileCache.keys().next().value
    if (oldest !== undefined) fileCache.delete(oldest)
  }
  return fd
}

async function buildAggregate(root: string, cutoffMs: number): Promise<Map<string, DayAgg>> {
  const byDay = new Map<string, DayAgg>()
  const files: string[] = []
  const cfg = pricingConfig()
  const cutoffKey = dayKeyOf(new Date(cutoffMs))
  await collectJsonl(join(root, '.claude', 'projects'), 2, files)
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    await collectJsonl(join(root, entry.name, '.claude', 'projects'), 2, files)
  }
  const fileSet = new Set(files)

  // 全局 message.id 去重：跨转录重复记录只计一次（同 id 取各字段最大值）。
  const gIndex = new Map<string, number>()
  const gIds: string[] = []
  const gIn: number[] = []
  const gCr: number[] = []
  const gCw: number[] = []
  const gOut: number[] = []
  const gWeb: number[] = []
  const gModel: number[] = []
  const gTs: number[] = []
  const gFallback: number[] = []
  for (const f of files) {
    const fd = await aggregateFile(f, cutoffMs)
    if (!fd || !fd.ids.length) continue
    const n = fd.ids.length
    for (let i = 0; i < n; i++) {
      const id = fd.ids[i]!
      const gi = gIndex.get(id)
      if (gi === undefined) {
        const at = gIds.length
        gIndex.set(id, at)
        gIds.push(id)
        gIn.push(fd.input[i]!)
        gCr.push(fd.cr[i]!)
        gCw.push(fd.cw[i]!)
        gOut.push(fd.out[i]!)
        gWeb.push(fd.web[i]!)
        gModel.push(fd.model[i]!)
        gTs.push(fd.ts[i]!)
        gFallback.push(fd.mtimeMs)
      } else {
        if (fd.input[i]! > gIn[gi]!) gIn[gi] = fd.input[i]!
        if (fd.cr[i]! > gCr[gi]!) gCr[gi] = fd.cr[i]!
        if (fd.cw[i]! > gCw[gi]!) gCw[gi] = fd.cw[i]!
        if (fd.out[i]! > gOut[gi]!) gOut[gi] = fd.out[i]!
        if (fd.web[i]! > gWeb[gi]!) gWeb[gi] = fd.web[i]!
        if (!gTs[gi] && fd.ts[i]) gTs[gi] = fd.ts[i]!
      }
    }
  }
  // 清掉已不存在的文件缓存（归档/删除后不再占内存，也避免下次误命中）。
  for (const k of fileCache.keys()) {
    if (!fileSet.has(k)) fileCache.delete(k)
  }

  for (let i = 0; i < gIds.length; i++) {
    const tokens = gIn[i]! + gCr[i]! + gCw[i]! + gOut[i]!
    if (tokens <= 0) continue
    const ts = gTs[i] || gFallback[i]!
    const dk = dayKeyOf(new Date(ts))
    if (dk < cutoffKey) continue
    const model = modelKeys[gModel[i]!] || ''
    const costUsd = costOf(model, gIn[i]!, gCr[i]!, gCw[i]!, gOut[i]!, gWeb[i]!, ts, cfg)
    const cur = byDay.get(dk) || { tokens: 0, costUsd: 0 }
    cur.tokens += tokens
    cur.costUsd += costUsd
    byDay.set(dk, cur)
  }
  aggCache = { root, at: Date.now(), byDay }
  return byDay
}

export async function getUsageCalendar(root: string): Promise<UsageCalendar> {
  const now = Date.now()
  const cutoffMs = now - (DAY_WINDOW - 1) * 86_400_000
  let byDay: Map<string, DayAgg>
  if (aggCache && aggCache.root === root && now - aggCache.at < AGG_TTL_MS) {
    byDay = aggCache.byDay
  } else if (inflight && inflight.root === root) {
    byDay = await inflight.promise
  } else {
    const promise = buildAggregate(root, cutoffMs).finally(() => {
      if (inflight && inflight.promise === promise) inflight = null
    })
    inflight = { root, promise }
    byDay = await promise
  }
  const rate = getUsdCnyRate()
  const hasRate = typeof rate === 'number' && rate > 0
  const currency = hasRate ? '¥' : '$'
  const mult = hasRate ? rate : 1
  const cutoff = dayKeyOf(new Date(cutoffMs))
  const days: Record<string, UsageCalendarDay> = {}
  for (const [k, v] of byDay) {
    if (k < cutoff) continue
    if (v.tokens <= 0 && v.costUsd <= 0) continue
    days[k] = { tokens: Math.round(v.tokens), cost: Math.round(v.costUsd * mult * 1e6) / 1e6 }
  }
  return { currency, days }
}
