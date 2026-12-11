// 分层校验器：检查 src/web/client/**/*.js 的静态 import 依赖图是否违反分层约定。
//
// 运行（无副作用，只读源码、只打印）：
//   F:/@WrokSpace/.tools/bun/bun.exe scripts/check-layering.ts          # 只报告，exit 0
//   F:/@WrokSpace/.tools/bun/bun.exe scripts/check-layering.ts --strict # 有「真违规」时 exit 1
//   F:/@WrokSpace/.tools/bun/bun.exe scripts/check-layering.ts --graph  # 附加依赖图摘要（度数/层级/按层边数）
//   F:/@WrokSpace/.tools/bun/bun.exe scripts/check-layering.ts --self-test  # 只跑 SCC 分桶判据的自测（合成图），不扫源码
//
// 规则（--strict 只看「分层真违规」= 未声明的跨层成环/逆向/卡边界）：
//   1. 成环：import 图里长度 >1 的强连通分量（Tarjan SCC）按「是否含跨层边」分两桶——
//      **跨层 SCC**（含任一条低层→高层的边）＝分层违规；**同层 SCC**（内部边全在同一层）＝
//      结构告警，不计入分层违规（同层环不违反分层约束，但仍是架构风险，必须保持可见）。
//      理由：跨层边清零后残余 SCC 必然同层，若一律算违规则分层治理永远无法收敛到 0。
//   2. 逆向依赖：低层 import 高层（core 0 → engine 1 → feature 2 → views 3 → app 4）。
//   3. 卡边界：views/cards/<name>/ 的卡组件不得互相 import（同卡目录内部除外）——
//      卡只能依赖 Shared Kernel core/* 与 registry 契约，不得依赖兄弟卡组件。
//
// ── 违规基线（BASELINE）─────────────────────────────────────────
// 跨层依赖经人工评审后登记在 BASELINE，分两档：
//   kind='例外'  ：合理跨层依赖（共享原语/契约），永不计入违规；
//   kind='待治理'：已知跨层依赖，修法＝契约下沉/接口化（无行为变更），已排期、不阻塞 --strict。
// 未登记在 BASELINE 的跨层依赖才算「真违规」；--strict 仅对真违规 exit 1。
// 键必须与实际违规边逐字对应（"from → to"，模块相对 SRC 的路径）；不再命中的条目会告警，
// 以防基线腐化（边被修好/改名后必须同步删除基线条目）。
//
// 背景：web-src 的 ESM import 在构建时被 bundle-web-modules.ts 剥除拼成单 IIFE，
// 模块边界只是源码组织、非运行时边界；此脚本把 import 声明变成可校验的约束（纯源码卫生）。

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, dirname, sep } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const SRC = join(ROOT, 'src/web/client')
const STRICT = process.argv.includes('--strict')
const GRAPH = process.argv.includes('--graph')

// ── 分层定义（低 → 高）──────────────────────────────────────────
// 数字越小越底层；允许 import 同层或更低层，禁止 import 更高层（逆向依赖）。
const LAYER = {
  core: 0,    // 叶子：无业务依赖的工具模块
  engine: 1,  // 状态/生命周期/网关
  feature: 2, // 业务功能块
  views: 3,   // 视图/卡片注册
  app: 4,     // 入口
}
const LAYER_NAME = ['core', 'engine', 'feature', 'views', 'app']

// core/ 内部再分：叶集合 vs 引擎集合（引擎项可能在 core/ 或 engine/ 目录下）
const CORE_LEAVES = new Set(['util', 'icons', 'markdown', 'math-spec', 'storage', 'char', 'mention-syntax', 'ui-state'])
const ENGINE_MODULES = new Set(['state', 'live', 'gateway', 'sessions'])
const FEATURE_DIRS = new Set(['chat', 'inputbar', 'sidebar', 'feature'])

// ── 违规基线（已人工评审的跨层依赖；键 = "from → to"）────────────
// 2026-10-10 分层治理 Phase 2（契约下沉）：14 条待治理 + 1 条例外全部随契约下沉到 engine/feature
// 而消失（views/registry.js → engine/registry.js、ext-card/preview-card 拆出 engine/ext-decl.js +
// feature/preview-frame.js），BASELINE 清空。余下 21 条 engine→feature（事件反转型）属下一批高风险项。
type Disp = { kind: '例外' | '待治理'; reason: string }
const BASELINE: Record<string, Disp> = {}

/** 由模块相对路径（相对 SRC，形如 "core/state.js"）判定所属层；无法判定返回 null。 */
function layerOf(rel: string): number | null {
  const parts = rel.split('/')
  const dir = parts[0]
  if (parts.length === 1) return dir === 'app.js' ? LAYER.app : null
  if (dir === 'views') return LAYER.views
  if (FEATURE_DIRS.has(dir)) return LAYER.feature
  if (dir === 'engine') return LAYER.engine
  if (dir === 'core') {
    const base = parts[parts.length - 1].replace(/\.js$/, '')
    if (CORE_LEAVES.has(base)) return LAYER.core
    if (ENGINE_MODULES.has(base)) return LAYER.engine
    // 其余 core/* 暂按引擎层处理（auth/panel/viewport 等非叶子工具）
    return LAYER.engine
  }
  return null
}

/** SCC 分桶判据：分量内含任一条跨层内部边 ⇒ 分层违规（true）；全同层 ⇒ 结构告警（false）。 */
function sccHasCrossLayer(comp: string[], e: Map<string, Set<string>>): boolean {
  const compSet = new Set(comp)
  for (const from of comp) {
    const fl = layerOf(from)
    if (fl === null) continue
    for (const to of e.get(from) ?? []) {
      if (!compSet.has(to)) continue
      const tl = layerOf(to)
      if (tl !== null && tl !== fl) return true
    }
  }
  return false
}

// ── 自测（--self-test）：SCC 分桶判据回归 ───────────────────────
// 风险：成环判据放宽为「同层不算违规」后，若分类器退化成「恒判同层」，跨层环会被静默放过、
// 分层校验形同虚设。此自测用合成图钉死分类器两侧行为（跨层必判违规 / 同层必不判违规）。
if (process.argv.includes('--self-test')) {
  const mk = (pairs: [string, string][]) => {
    const g = new Map<string, Set<string>>()
    for (const [a, b] of pairs) { if (!g.has(a)) g.set(a, new Set()); g.get(a)!.add(b) }
    return g
  }
  const cases: { name: string; comp: string[]; g: Map<string, Set<string>>; want: boolean }[] = [
    { name: 'engine 同层环 ⇒ 告警', comp: ['engine/live.js', 'engine/gateway.js'], want: false,
      g: mk([['engine/live.js', 'engine/gateway.js'], ['engine/gateway.js', 'engine/live.js']]) },
    { name: 'feature 同层环 ⇒ 告警', comp: ['chat/route.js', 'chat/messages.js'], want: false,
      g: mk([['chat/route.js', 'chat/messages.js'], ['chat/messages.js', 'chat/route.js']]) },
    { name: 'core 同层环 ⇒ 告警', comp: ['core/util.js', 'core/icons.js'], want: false,
      g: mk([['core/util.js', 'core/icons.js'], ['core/icons.js', 'core/util.js']]) },
    { name: 'core⇄engine 跨层环 ⇒ 违规', comp: ['core/util.js', 'engine/live.js'], want: true,
      g: mk([['core/util.js', 'engine/live.js'], ['engine/live.js', 'core/util.js']]) },
    { name: 'engine→feature→engine 跨层环 ⇒ 违规', comp: ['engine/live.js', 'engine/sessions.js', 'feature/preview-frame.js'], want: true,
      g: mk([['engine/live.js', 'feature/preview-frame.js'], ['feature/preview-frame.js', 'engine/sessions.js'], ['engine/sessions.js', 'engine/live.js']]) },
  ]
  let pass = 0
  const fails: string[] = []
  for (const c of cases) {
    const got = sccHasCrossLayer(c.comp, c.g)
    if (got === c.want) pass++
    else fails.push(`${c.name}（期望 ${c.want}，实得 ${got}）`)
  }
  // 反向哨兵：分量外的跨层边不得污染判定
  const outside = mk([['engine/live.js', 'engine/gateway.js'], ['engine/gateway.js', 'engine/live.js'], ['engine/live.js', 'feature/preview-frame.js']])
  if (!sccHasCrossLayer(['engine/live.js', 'engine/gateway.js'], outside)) pass++
  else fails.push('分量外的跨层边不得计入（泄漏）')
  const total = cases.length + 1
  console.log(`分层判据自测（SCC 分桶）  ${pass}/${fails.length}`)
  for (const f of fails) console.log(`  ✗ ${f}`)
  process.exit(fails.length ? 1 : 0)
}

// ── 扫描：建模块级有向图 ────────────────────────────────────────
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (name.endsWith('.js')) out.push(p)
  }
  return out
}

const files = walk(SRC)
const mods = files.map(f => relative(SRC, f).split(sep).join('/'))
const modSet = new Set(mods)

const edges = new Map<string, Set<string>>()
for (const m of mods) edges.set(m, new Set())

// import { … } from '<specifier>'
const IMPORT_RE = /import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g

for (const f of files) {
  const from = relative(SRC, f).split(sep).join('/')
  const text = readFileSync(f, 'utf8')
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1]
    if (!spec.startsWith('.')) continue // 只处理相对路径的本地模块
    const resolved = relative(SRC, resolve(dirname(f), spec)).split(sep).join('/')
    if (resolved === from) continue
    if (modSet.has(resolved)) edges.get(from)!.add(resolved)
  }
}

const keyOf = (from: string, to: string) => `${from} → ${to}`
const usedBaseline = new Set<string>()

// ── 违规 1：逆向依赖（下层 import 上层）────────────────────────
// 按 BASELINE 分桶：例外（不计）/ 待治理（不计入 strict）/ 真违规（strict）
type Rev = { from: string; to: string; fl: number; tl: number }
const reverseExc: Rev[] = []
const reverseGov: Rev[] = []
const reverseTrue: Rev[] = []
for (const [from, tos] of edges) {
  const fl = layerOf(from)
  for (const to of tos) {
    const tl = layerOf(to)
    if (fl === null || tl === null) continue
    if (tl > fl) {
      const r: Rev = { from, to, fl, tl }
      const b = BASELINE[keyOf(from, to)]
      if (b) usedBaseline.add(keyOf(from, to))
      if (b?.kind === '例外') reverseExc.push(r)
      else if (b?.kind === '待治理') reverseGov.push(r)
      else reverseTrue.push(r)
    }
  }
}

// ── 违规 3：卡边界（views/cards/** 卡组件不得互相 import）──────
/** 卡组件模块 → 其卡目录名；非卡模块返回 null。 */
const CARD_RE = /^views\/cards\/([^/]+)\//
function cardOf(m: string): string | null {
  const mm = CARD_RE.exec(m)
  return mm ? mm[1] : null
}
type CardEdge = { from: string; to: string; fromCard: string; toCard: string }
const cardExc: CardEdge[] = []
const cardTrue: CardEdge[] = []
for (const [from, tos] of edges) {
  const fc = cardOf(from)
  if (fc === null) continue
  for (const to of tos) {
    const tc = cardOf(to)
    if (tc === null || tc === fc) continue // 同卡目录内部 import 合法
    const c: CardEdge = { from, to, fromCard: fc, toCard: tc }
    const b = BASELINE[keyOf(from, to)]
    if (b) usedBaseline.add(keyOf(from, to))
    if (b?.kind === '例外') cardExc.push(c)
    else cardTrue.push(c)
  }
}

// ── 违规 2：成环（Tarjan SCC）──────────────────────────────────
const index = new Map<string, number>()
const low = new Map<string, number>()
const onStack = new Set<string>()
const stack: string[] = []
let counter = 0
const sccs: string[][] = []

function strongconnect(v: string) {
  index.set(v, counter); low.set(v, counter); counter++
  stack.push(v); onStack.add(v)
  for (const w of edges.get(v)!) {
    if (!index.has(w)) { strongconnect(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
    else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
  }
  if (low.get(v) === index.get(v)) {
    const comp: string[] = []
    let w: string
    do { w = stack.pop()!; onStack.delete(w); comp.push(w) } while (w !== v)
    if (comp.length > 1) sccs.push(comp.reverse())
  }
}
for (const m of mods) if (!index.has(m)) strongconnect(m)

// SCC 分桶：含跨层边 = 分层违规；内部边全同层 = 结构告警（不计入 --strict）。
const crossSccs: string[][] = []
const sameSccs: string[][] = []
for (const comp of sccs) (sccHasCrossLayer(comp, edges) ? crossSccs : sameSccs).push(comp)
crossSccs.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]))
sameSccs.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]))

/** 在一个 SCC 内找一条示例环路径。 */
function exampleCycle(comp: string[]): string[] {
  const set = new Set(comp)
  const start = comp[0]
  const path: string[] = []
  const seen = new Set<string>()
  function dfs(v: string): boolean {
    if (seen.has(v)) return v === start && path.length > 1
    seen.add(v); path.push(v)
    for (const w of edges.get(v)!) {
      if (!set.has(w)) continue
      if (w === start) { path.push(w); return true }
      if (dfs(w)) return true
    }
    seen.delete(v); path.pop()
    return false
  }
  return dfs(start) ? path : comp
}

// ── 报告 ────────────────────────────────────────────────────────
const edgeCount = [...edges.values()].reduce((a, s) => a + s.size, 0)
console.log('web-src 分层校验  (nodes=%d  edges=%d)', mods.length, edgeCount)
console.log('分层: ' + LAYER_NAME.map((n, i) => `${i}=${n}`).join(' → '))
console.log('')

// ── 依赖图摘要（--graph）────────────────────────────────────────
if (GRAPH) {
  const inDeg = new Map<string, number>(mods.map(m => [m, 0]))
  for (const [, tos] of edges) for (const t of tos) inDeg.set(t, inDeg.get(t)! + 1)

  const layerNameOf = (m: string): string => {
    const l = layerOf(m)
    return l === null ? '?' : LAYER_NAME[l]
  }

  // 层级分布
  const dist = new Array<number>(LAYER_NAME.length).fill(0)
  let unlayered = 0
  for (const m of mods) { const l = layerOf(m); if (l === null) unlayered++; else dist[l]++ }

  // 按层聚合的边数
  const agg = new Map<string, number>()
  for (const [from, tos] of edges) {
    const fname = layerNameOf(from)
    for (const to of tos) {
      const k = `${fname} → ${layerNameOf(to)}`
      agg.set(k, (agg.get(k) ?? 0) + 1)
    }
  }

  console.log('【依赖图摘要】')
  console.log('  层级分布: ' + LAYER_NAME.map((n, i) => `${n}=${dist[i]}`).join('  ') + (unlayered ? `  未分层=${unlayered}` : ''))
  console.log('  按层聚合边数:')
  for (const [k, v] of [...agg.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`    ${k}: ${v}`)
  }
  console.log('  模块度数 (out=出边 / in=入边，按总度降序):')
  const deg = mods.map(m => ({ m, out: edges.get(m)!.size, in: inDeg.get(m)! }))
  deg.sort((a, b) => (b.out + b.in) - (a.out + a.in) || a.m.localeCompare(b.m))
  for (const d of deg) console.log(`    [${layerNameOf(d.m)}] ${d.m}  out=${d.out} in=${d.in}`)
  console.log('')
}

const totalRev = reverseExc.length + reverseGov.length + reverseTrue.length
const totalCard = cardExc.length + cardTrue.length

console.log(`【跨层成环】分层违规 ${crossSccs.length} 个`)
for (const comp of crossSccs) {
  const cyc = exampleCycle(comp)
  console.log(`  • 环(${comp.length}): ${cyc.join(' → ')}`)
}
console.log('')

console.log(`【同层成环】结构告警 ${sameSccs.length} 个（不计入分层违规，保留为后续架构治理项）`)
for (const comp of sameSccs) {
  const layers = [...new Set(comp.map(layerOf).filter((l) => l !== null))].sort((a, b) => a - b)
  const cyc = exampleCycle(comp)
  console.log(`  • ${layers.map((l) => LAYER_NAME[l]).join('/')} 内环(${comp.length}): ${cyc.join(' → ')}`)
}
console.log('')

console.log(`【真违规·逆向依赖】下层 import 上层 ${reverseTrue.length} 条`)
reverseTrue.sort((a, b) => a.fl - b.fl || a.from.localeCompare(b.from))
for (const r of reverseTrue) {
  console.log(`  • ${r.from} [${LAYER_NAME[r.fl]}] → ${r.to} [${LAYER_NAME[r.tl]}]`)
}
console.log('')

console.log(`【真违规·卡边界】卡组件互相 import ${cardTrue.length} 条`)
cardTrue.sort((a, b) => a.fromCard.localeCompare(b.fromCard) || a.from.localeCompare(b.from))
for (const c of cardTrue) {
  console.log(`  • ${c.from} [卡:${c.fromCard}] → ${c.to} [卡:${c.toCard}]`)
}
console.log('')

console.log(`【合理例外】声明 ${reverseExc.length + cardExc.length} 条（共享原语/契约，不计入违规）`)
for (const r of [...reverseExc].sort((a, b) => a.from.localeCompare(b.from))) {
  console.log(`  • ${r.from} [${LAYER_NAME[r.fl]}] → ${r.to} [${LAYER_NAME[r.tl]}]`)
  console.log(`      └ ${BASELINE[keyOf(r.from, r.to)]!.reason}`)
}
for (const c of cardExc) {
  console.log(`  • ${c.from} [卡:${c.fromCard}] → ${c.to} [卡:${c.toCard}]`)
  console.log(`      └ ${BASELINE[keyOf(c.from, c.to)]!.reason}`)
}
console.log('')

console.log(`【待治理】已知跨层依赖 ${reverseGov.length} 条（契约下沉/接口化，无行为变更，不阻塞 --strict）`)
reverseGov.sort((a, b) => a.fl - b.fl || a.from.localeCompare(b.from))
for (const r of reverseGov) {
  console.log(`  • ${r.from} [${LAYER_NAME[r.fl]}] → ${r.to} [${LAYER_NAME[r.tl]}]`)
  console.log(`      └ ${BASELINE[keyOf(r.from, r.to)]!.reason}`)
}
console.log('')

// ── 基线腐化告警：登记但已不再命中的条目 ───────────────────────
const stale = Object.keys(BASELINE).filter(k => !usedBaseline.has(k))
if (stale.length) {
  console.log(`⚠ 基线腐化：${stale.length} 条已声明但未命中任何违规（边上已修好/改名，须同步删除基线条目）`)
  for (const k of stale) console.log(`  • ${k}`)
  console.log('')
}

const trueBad = crossSccs.length + reverseTrue.length + cardTrue.length
console.log(`合计：分层真违规 ${trueBad}（跨层成环 ${crossSccs.length} + 逆向 ${reverseTrue.length} + 卡边界 ${cardTrue.length}）`
  + `  例外 ${reverseExc.length + cardExc.length}  待治理 ${reverseGov.length}`
  + `  ＝ 违规总量 ${trueBad + reverseExc.length + cardExc.length + reverseGov.length}`)
console.log(`（跨层依赖总量：逆向 ${totalRev} + 卡边界 ${totalCard}）`)
console.log(`同层结构环 ${sameSccs.length} 个（不违反分层约束，不计入分层真违规）`)
if (STRICT && trueBad > 0) process.exit(1)
