import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'

const pkg = await Bun.file(new URL('../package.json', import.meta.url)).json() as {
  name: string
  version: string
}

// 子脚本一律用「当前正在跑的 bun」启动，而非 PATH 里的 `bun`——本机 bun 是便携副本
// （<便携根>\.tools\bun\bun.exe），不在 PATH；裸名会 ENOENT 打断构建。
const BUN_BIN = process.execPath

const args = process.argv.slice(2)
const compile = args.includes('--compile')
const dev = args.includes('--dev')

// 同引擎独立构建目标（TS 用分离入口 + 编译期裁剪）：
//   cli  → 仅引擎与 TUI（保留 --print，不嵌网关/moli/前端，不自动开浏览器）
//   web  → 引擎 + 内嵌网关与 Web 前端（双击只开 Web，不弹终端；自身充当会话入口）
//   gui  → 仅预留构建接口，不产出空壳可执行文件
function targetArg(): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!
    if (a.startsWith('--target=')) return a.slice('--target='.length)
    if (a === '--target' && args[i + 1]) return args[i + 1]!
  }
  return null
}
const target = targetArg()
if (target === 'gui') {
  console.error('[build] GUI 目标仅预留构建接口，不产出空壳可执行文件')
  process.exit(2)
}
if (target !== null && target !== 'cli' && target !== 'web') {
  console.error(`[build] 未知构建目标: ${target}（可用: cli, web, gui[预留]）`)
  process.exit(2)
}

const fullExperimentalFeatures = [
  'AGENT_CWD',
  'AGENT_MEMORY_SNAPSHOT',
  'AGENT_TRIGGERS',
  'AGENT_TRIGGERS_REMOTE',
  'AWAY_SUMMARY',
  'BASH_CLASSIFIER',
  'BUILTIN_EXPLORE_PLAN_AGENTS',
  'CACHED_MICROCOMPACT',
  'COMPACTION_REMINDERS',
  'CONNECTOR_TEXT',
  'EXTRACT_MEMORIES',
  'HISTORY_PICKER',
  'HOOK_PROMPTS',
  'KAIROS_BRIEF',
  'KAIROS_CHANNELS',
  'LODESTONE',
  'MCP_RICH_OUTPUT',
  'MESSAGE_ACTIONS',
  'NATIVE_CLIPBOARD_IMAGE',
  'NEW_INIT',
  'POWERSHELL_AUTO_MODE',
  'PROMPT_CACHE_BREAK_DETECTION',
  'QUICK_SEARCH',
  'SHOT_STATS',
  'TEAMMEM',
  'TOKEN_BUDGET',
  'TREE_SITTER_BASH',
  'TREE_SITTER_BASH_SHADOW',
  'ULTRAPLAN',
  'ULTRATHINK',
  'UNATTENDED_RETRY',
  'VERIFICATION_AGENT',
  'VOICE_MODE',
] as const

function runCommand(cmd: string[]): string | null {
  const proc = Bun.spawnSync({
    cmd,
    cwd: process.cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
  })

  if (proc.exitCode !== 0) {
    return null
  }

  return new TextDecoder().decode(proc.stdout).trim() || null
}

// dev 版本串 = <base>+<构建元数据>。构建元数据必须挂在 `+` 而非 `-`：
// `-` 在 SemVer 里引出 pre-release 段（语义「某版本的预发布版」，且优先级低于该版本本身），
// 把已发布产物标成比 base 更早的预发布属于自相矛盾；`+` 引出 build metadata，
// 不参与优先级比较，语义正是「同版本、不同构建」——dev 与正式版的区分另由产物名
// 的 `cli-dev-` 前缀承载（见下方 outfile 推导）。
function getDevVersion(baseVersion: string): string {
  const timestamp = new Date().toISOString()
  const date = timestamp.slice(0, 10).replaceAll('-', '')
  const time = timestamp.slice(11, 19).replaceAll(':', '')
  const sha = runCommand(['git', 'rev-parse', '--short=8', 'HEAD']) ?? 'unknown'
  return `${baseVersion}+${date}.t${time}.sha${sha}`
}

function getVersionChangelog(): string {
  return (
    runCommand(['git', 'log', '--format=%h %s', '-20']) ??
    'Local development build'
  )
}

// 2026-08-25 用户定案：PRIVATE_GATEWAY（内置私有化网关）进默认特性——所有构建默认含 /server，
// 无需再显式 --feature=PRIVATE_GATEWAY（build:dev:gateway 显式传入仍按显式代号命名产物）
// 2026-09-15 用户定案：SESSION_LINK（会话间协作 session_send）进默认特性——工具未暴露任何会话时
// 完全惰性（isEnabled 恒真但 checkPermissions 无授权目标即拒），进默认收益 = 免专用 flag 构建即可实测。
// 2026-10-11 用户定案：CARD_API（卡片公开 API 的 agent 侧工具 CardCall）进默认特性——门控点 =
// tools.ts 登记 + CardCallTool.isEnabled()（feature('CARD_API')）；无浏览器在场时 list 返回空、call 明确报错。
// VOICE_MODE（/voice 等语音 UI）默认关：voice_stream 后端随 OAuth 移除已不可用，flag 仅剩 UI/按键编排，
// 需显式 --feature=VOICE_MODE 才编入。
// AGENT_CWD（跨 cwd 组员/子 agent：Agent 工具 cwd 参数 + 会话根覆盖）进默认特性——
// 组员须与该 cwd 的 peer 行为一致（读目标项目 CLAUDE.md/settings/rules/skills/memory，
// 转录落目标项目），是 Pj16 多项目协作的基础能力，无需专用 flag 构建即可实测。
const defaultFeatures = ['AGENT_CWD', 'BUILTIN_EXPLORE_PLAN_AGENTS', 'PRIVATE_GATEWAY', 'REACTIVE_COMPACT', 'SESSION_LINK', 'CARD_API', 'KAIROS', 'WEB_CONSOLE']
const featureSet = new Set(defaultFeatures)
// 显式 --feature=X 的代号集合：用于输出 exe 以 feature 代号命名（feature 构建不复用默认 cli-dev 名，避免互相覆盖）
const explicitFeatures = new Set<string>()
// 本地时间戳 YYYYMMDDHHMMSS，用于产物命名，区分不同构建
function getBuildTimestamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === '--feature-set' && args[i + 1]) {
    if (args[i + 1] === 'dev-full') {
      for (const feature of fullExperimentalFeatures) {
        featureSet.add(feature)
      }
    }
    i += 1
    continue
  }
  if (arg === '--feature-set=dev-full') {
    for (const feature of fullExperimentalFeatures) {
      featureSet.add(feature)
    }
    continue
  }
  if (arg === '--feature' && args[i + 1]) {
    featureSet.add(args[i + 1]!)
    explicitFeatures.add(args[i + 1]!)
    i += 1
    continue
  }
  if (arg.startsWith('--feature=')) {
    const f = arg.slice('--feature='.length)
    featureSet.add(f)
    explicitFeatures.add(f)
  }
}
// 默认编入助手能力，只有助手会话可接管内置任务。显式 AGENT_TRIGGERS 保留独立调度。
if (!featureSet.has('AGENT_TRIGGERS')) featureSet.add('ASSISTANT_ONLY_CRON')
// 启用 KAIROS 时一并编入 AGENT_TRIGGERS：常驻助手模式的 durable 定时任务
// （catch-up/morning-checkin/dream）依赖 cron 调度器与 Cron* 工具；AGENT_TRIGGERS
// 自身仍可独立启用，产物命名不受影响（只看 explicitFeatures）。
if (featureSet.has('KAIROS')) featureSet.add('AGENT_TRIGGERS')
// CLI 目标编译期裁剪 Web 控制台分支（--gateway、/server 拉起、内嵌载荷）。
if (target === 'cli') featureSet.delete('WEB_CONSOLE')
const features = [...featureSet]

// 2026-08-25 用户定案：dev 构建（build:dev / build:dev:gateway）产物直接输出到项目根
// （仓库根 Floria 的上一级 = 便携项目根，免手动复制部署）。基于脚本位置推导
// （import.meta.url = <项目根>/Floria/scripts/build.ts → 上两级），不依赖 cwd。
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url)) // <项目根>/Floria/scripts
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..', '..') // <项目根>

// 便携配置根（工作区全局根）：按 `.claude/.claude-portable` 标记逐级上溯定位
function findPortableRoot(start: string): string {
  let d = start
  while (true) {
    if (existsSync(join(d, '.claude', '.claude-portable'))) return d
    const up = dirname(d)
    if (up === d) return dirname(start)
    d = up
  }
}
const PORTABLE_ROOT = findPortableRoot(PROJECT_ROOT)

// 产物命名 = <前缀>-<YYYYMMDDHHMMSS>[-<显式 feature 代号>]，Windows 输出 .exe；
// 时间戳保证不同构建不覆盖，显式 --feature 代号在时间戳后追加（多个用 + 连接）
// compile（正式发布）仍输出 ./dist/，dev/普通构建直出工作区全局根
const baseOutfile = target
  ? `./dist/floria-${target}`
  : compile
    ? dev
      ? './dist/cli-dev'
      : './dist/cli'
    : dev
      ? join(PORTABLE_ROOT, 'cli-dev')
      : join(PORTABLE_ROOT, 'cli')
const buildTimestamp = getBuildTimestamp()
const outfile =
  explicitFeatures.size > 0
    ? `${baseOutfile}-${buildTimestamp}-${[...explicitFeatures].join('+')}`
    : `${baseOutfile}-${buildTimestamp}`
const buildTime = new Date().toISOString()
const version = dev ? getDevVersion(pkg.version) : pkg.version

const outDir = dirname(outfile)
if (outDir !== '.') {
  mkdirSync(outDir, { recursive: true })
}

const externals = [
  '@ant/*',
  'audio-capture-napi',
  'image-processor-napi',
  'modifiers-napi',
  'url-handler-napi',
]

// sharp stub（2026-09-04）：自包含 exe 内 sharp 原生绑定无法加载（@img/sharp-win32-x64 的
// .node 依赖同目录 libvips DLL，兄弟 DLL 打包后到不了位 → LoadLibrary 失败），而
// @huggingface/transformers 对 sharp 是静态 import（image.js:17）——不 stub 则 transformers
// 整包加载即炸，BGE 文本嵌入链瘫痪。仅对 transformers 的 import 重定向：BGE 纯文本嵌入
// 不调用 sharp 任何 API，stub 保持可 import（保住模块图）但真实调用立即报错（不留兜底）。
// 其它 importer（FileReadTool 等）保持真 sharp，行为不变（exe 内其自带 try/catch 降级链）。
const SHARP_STUB_SOURCE = `
const thrower = (prop) => () => {
  throw new Error('sharp.' + String(prop) + '() is stubbed out of the compiled exe: native bindings cannot load in a self-contained binary (DLL siblings unavailable). Text-only pipelines are unaffected; run from source (bun run dev) for image processing.')
}
export default new Proxy({}, { get: (_t, prop) => thrower(prop) })
`

const sharpStubPlugin: BunPlugin = {
  name: 'sharp-stub-for-transformers',
  setup(builder) {
    builder.onResolve({ filter: /^sharp$/ }, (args) => {
      if (
        args.importer &&
        args.importer.includes('@huggingface') &&
        args.importer.includes('transformers')
      ) {
        return { path: 'sharp-stub', namespace: 'sharp-stub' }
      }
      return undefined
    })
    builder.onLoad({ filter: /.*/, namespace: 'sharp-stub' }, () => ({
      contents: SHARP_STUB_SOURCE,
      loader: 'js',
    }))
  },
}

// 2026-10-03：自包含 exe 内嵌 ripgrep——Bun 1.4.2 编译产物不再提供 argv0='rg' 的
// 内部分发（旧链 `command: process.execPath, argv0:'rg'` 会以 CLI 自身启动并把 --hidden
// 当未知选项，exit 1 被 ripgrep.ts 当作「无匹配」→ Grep/Glob 全路径恒空），而系统 rg
// 与 builtin 目录在本机均不可得。改为把本仓自带 rg 作为构建资产内嵌，运行时落地到
// 真实路径再 spawn（内嵌虚拟路径只可读、不可执行）。宿主平台二进制缺失即硬失败，
// 不静默降级（降级=回到「Grep 恒空」的坑）。
const rgBinPath = resolve(
  SCRIPT_DIR,
  '..',
  'src',
  'vendor',
  'ripgrep',
  `${process.arch}-${process.platform}`,
  process.platform === 'win32' ? 'rg.exe' : 'rg',
)
if (!existsSync(rgBinPath)) {
  console.error(
    `[build] 自带 ripgrep 缺失：${rgBinPath}（Grep/Glob 依赖它，拒绝产出不可用的 exe）`,
  )
  process.exit(1)
}

const ripgrepEmbedPlugin: BunPlugin = {
  name: 'ripgrep-bin-embed',
  setup(builder) {
    builder.onResolve({ filter: /^virtual:ripgrep-bin$/ }, () => ({
      path: rgBinPath,
      namespace: 'ripgrep-bin',
    }))
    builder.onLoad({ filter: /.*/, namespace: 'ripgrep-bin' }, async () => ({
      contents: new Uint8Array(await Bun.file(rgBinPath).arrayBuffer()),
      loader: 'file',
    }))
  },
}

const defines = {
  'process.env.USER_TYPE': JSON.stringify('external'),
  'process.env.CLAUDE_CODE_FORCE_FULL_LOGO': JSON.stringify('true'),
  ...(dev
    ? { 'process.env.NODE_ENV': JSON.stringify('development') }
    : {}),
  ...(dev
    ? {
        'process.env.CLAUDE_CODE_EXPERIMENTAL_BUILD': JSON.stringify('true'),
      }
    : {}),
  'process.env.CLAUDE_CODE_VERIFY_PLAN': JSON.stringify('false'),
  'process.env.CCR_FORCE_BUNDLE': JSON.stringify('true'),
  'MACRO.VERSION': JSON.stringify(version),
  'MACRO.BUILD_TIME': JSON.stringify(buildTime),
  'MACRO.PACKAGE_URL': JSON.stringify(pkg.name),
  'MACRO.NATIVE_PACKAGE_URL': 'undefined',
  'MACRO.FEEDBACK_CHANNEL': JSON.stringify('github'),
  'MACRO.ISSUES_EXPLAINER': JSON.stringify(
    'use the /feedback command to report a feature request or bug.',
  ),
  'MACRO.VERSION_CHANGELOG': JSON.stringify(
    dev ? getVersionChangelog() : 'https://github.com/paoloanzn/claude-code',
  ),
} as const

// Refresh the embedded frontend before Cargo checks include_bytes!("../../assets.bin").
// An explicit payload is a prebuilt gateway supplied by the caller.
// --gateway-sidecar co-builds a separate signed-by-digest payload for local comparison.
const sidecarMode = args.includes('--gateway-sidecar')
const single = args.includes('--single-exe')
if (single && (!compile || sidecarMode)) throw new Error('--single-exe requires --compile without --gateway-sidecar')
// 目标裁剪：CLI 目标不嵌入网关/moli；Web 目标嵌入网关与可用时的 moli；默认构建保持原行为。
const toolsEnabled = target ? compile : single
const embedGateway = target !== 'cli'
const embedAgentFile = toolsEnabled
const moliPath = resolve(process.env.FLORIA_MOLI_PAYLOAD || join(PORTABLE_ROOT, '.tools/moli/moli.exe'))
const embedMoli = toolsEnabled && target !== 'cli' && (existsSync(moliPath) || target === null)
async function embedTool(name: string, file: string, enabled: boolean) {
  if (!enabled) return 'export const ' + name + ' = "", ' + name + 'Hash = "";'
  if (!existsSync(file)) throw new Error('Missing ' + name + ' payload: ' + file)
  const hash = new Bun.CryptoHasher('sha256').update(await Bun.file(file).arrayBuffer()).digest('hex')
  console.log('[' + name + '] embed', hash)
  return 'import ' + name + ' from ' + JSON.stringify(file.replaceAll('\\', '/')) +
    ' with { type: "file" };export { ' + name + ' };export const ' + name + 'Hash = ' + JSON.stringify(hash) + ';'
}
const fileToolBuild = Bun.spawnSync({
  cmd: ['cargo','build','--release','--locked','--offline','--manifest-path',
    join(PROJECT_ROOT,'FloriaInRust/rust/Cargo.toml'),'-p','file-tool','--bin','claw-agent-file',
    '--target-dir',join(PROJECT_ROOT,'.tool/build/file-tool')],
  stdout:'inherit',stderr:'inherit',
})
if (fileToolBuild.exitCode !== 0) throw new Error('Shared file tool build failed')
const tools = await embedTool('agentFile', join(PROJECT_ROOT,'.tool/build/file-tool/release/claw-agent-file.exe'), embedAgentFile) +
  await embedTool('moli', moliPath, embedMoli)
let gatewayPlugin: BunPlugin
if (!embedGateway) {
  console.log('[gateway] stubbed (target=' + target + ')')
  gatewayPlugin = {
    name: 'subpj2-gateway',
    setup(builder) {
      builder.onLoad({ filter: /[\\/]gatewayPayload\.ts$/ }, () => ({
        contents: 'export const payload = ""; export const sha256 = ""; export const sidecar = "";' + tools,
        loader: 'ts',
      }))
    },
  }
} else {
  const release = join(PROJECT_ROOT, '.tool/build/gateway/release/floria-gateway.exe')
  const source = process.env.FLORIA_GATEWAY_PAYLOAD
  const gatewayPath = source && !sidecarMode ? resolve(source) : release
  if (source && !sidecarMode) {
    if (!existsSync(gatewayPath)) throw new Error('Missing FLORIA_GATEWAY_PAYLOAD')
  } else {
    const frontend = Bun.spawnSync({
      cmd: [BUN_BIN, 'run', 'build'],
      cwd: join(PROJECT_ROOT, 'SubPj2-WebConsole/frontend'),
      stdout: 'inherit', stderr: 'inherit',
    })
    if (frontend.exitCode !== 0) throw new Error('SubPj2 frontend build failed')
    const result = Bun.spawnSync({
      cmd: ['cargo', 'build', '--release', '--locked', '--offline', '--manifest-path',
        join(PROJECT_ROOT,'SubPj2-WebConsole/WebInRust/Cargo.toml'), '--target-dir', join(PROJECT_ROOT,'.tool/build/gateway')],
      stdout: 'inherit', stderr: 'inherit',
    })
    if (result.exitCode !== 0) throw new Error('SubPj2 gateway build failed')
  }
  const digest = new Bun.CryptoHasher('sha256').update(await Bun.file(gatewayPath).arrayBuffer()).digest('hex')
  const sibling = sidecarMode ? 'floria-gateway-' + digest + '.exe' : ''
  if (sibling) {
    const dest = join(dirname(outfile), sibling)
    if (!existsSync(dest)) await Bun.write(dest, Bun.file(gatewayPath))
    if (new Bun.CryptoHasher('sha256').update(await Bun.file(dest).arrayBuffer()).digest('hex') !== digest)
      throw new Error('Sidecar checksum mismatch')
  }
  console.log('[gateway]', sibling || 'embed', digest)
  gatewayPlugin = {
    name: 'subpj2-gateway',
    setup(builder) {
      builder.onLoad({ filter: /[\\/]gatewayPayload\.ts$/ }, () => ({
        contents: (sidecarMode ? 'const payload = "";' :
          'import payload from ' + JSON.stringify(gatewayPath.replaceAll('\\', '/')) + ' with { type: "file" };') +
          'export { payload }; export const sha256 = ' + JSON.stringify(digest) +
          '; export const sidecar = ' + JSON.stringify(sibling) + ';' + tools,
        loader: 'ts',
      }))
    },
  }
}


// 2026-09-04：CLI spawn 改 Bun.build() API（旗标经探针验证完整等价，探针留档
// 20260904202312-sharp-stub-exe修复/）——API 才能挂 onResolve 插件做 sharp stub。
const entrypoint = target === 'web' ? './src/entrypoints/web.tsx' : './src/entrypoints/cli.tsx'
const result = await Bun.build({
  entrypoints: [entrypoint],
  target: 'bun',
  format: 'esm',
  minify: true,
  bytecode: true,
  packages: 'bundle',
  conditions: ['bun'],
  compile: {
    outfile,
    windowsIcon: 'assets/icon.ico',
  },
  external: externals,
  define: defines,
  features,
  plugins: [sharpStubPlugin, ripgrepEmbedPlugin, gatewayPlugin],
})

if (!result.success) {
  for (const log of result.logs) {
    console.error(log)
  }
  process.exit(1)
}

if (existsSync(outfile)) {
  chmodSync(outfile, 0o755)
}

// bun writes `<outfile>.exe` on Windows
const builtPath = existsSync(outfile) ? outfile : `${outfile}.exe`

console.log(`Built ${builtPath}`)

// Icon finalization: rewrite into a SINGLE RT_GROUP_ICON (id=1) so Windows
// Explorer does per-size frame selection (crisp at every size). bun's own
// `--windows-icon` embeds a two-group structure (IDI_MYICON 256-only) that
// Windows reuses for ALL sizes → over-sharpened small icons. See
// scripts/postprocess-icon.mjs. Failure here is non-fatal (bun's icon remains).
if (existsSync(builtPath)) {
  const post = Bun.spawnSync({
    cmd: [BUN_BIN, 'scripts/postprocess-icon.mjs', builtPath, 'assets/icon.ico'],
    cwd: process.cwd(),
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (post.exitCode !== 0) {
    console.warn(`[build] icon post-process failed (exit ${post.exitCode}); keeping bun-embedded icon`)
  }
}

// 全局根按命名族（前缀 + feature 后缀）各保留最新 2 份构建；更旧的移入全局 .trash。
// Windows 正在运行的 exe 不能删但同卷可改名移走；改名失败留给下次构建重试。
function pruneGlobalExes(keep: number): void {
  const families = new Map<string, { name: string; ts: string }[]>()
  for (const name of readdirSync(PORTABLE_ROOT)) {
    const m = /^(cli-dev|cli)-(\d{14})(?:-(.+))?\.exe$/i.exec(name)
    if (!m) continue
    const key = `${m[1]!.toLowerCase()}${m[3] ? `-${m[3]}` : ''}`
    const list = families.get(key) ?? []
    list.push({ name, ts: m[2]! })
    families.set(key, list)
  }
  for (const list of families.values()) {
    list.sort((a, b) => b.ts.localeCompare(a.ts))
    for (const old of list.slice(keep)) {
      const trashDir = join(PORTABLE_ROOT, '.trash')
      try {
        mkdirSync(trashDir, { recursive: true })
        renameSync(join(PORTABLE_ROOT, old.name), join(trashDir, old.name))
        console.log(`[build] 全局根裁剪：${old.name} → .trash`)
      } catch (e) {
        console.warn(`[build] 全局根裁剪跳过 ${old.name}（改名失败，下次重试）：${(e as Error).message}`)
      }
    }
  }
}

if (!target && !compile && existsSync(builtPath)) {
  pruneGlobalExes(2)
}

// dev 构建即部署：8124 上运行的若是别的 exe，构建完直接换成本次产物。
// 杀/起必须交给唯一重启模板（同进程零间隙，防旧会话 60s 节流抢先拉起旧网关）。
// 只对 --dev 生效；--compile 发布产物不碰现网。
function portHolderName(port: number): string | null {
  const out = runCommand(['netstat', '-ano'])
  if (!out) return null
  const pids = new Set<string>()
  for (const line of out.split('\n')) {
    if (!line.includes(`:${port}`) || !line.includes('LISTENING')) continue
    const cols = line.trim().split(/\s+/)
    pids.add(cols[cols.length - 1])
  }
  const pid = [...pids][0]
  if (!pid) return null
  const name = runCommand([
    'powershell', '-NoProfile', '-Command',
    `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").Name`,
  ])
  return name ? name.trim() : null
}

if (dev && !compile && !target && existsSync(builtPath)) {
  const holder = portHolderName(8124)
  const newName = builtPath.replace(/\\/g, '/').split('/').pop()!
  if (holder && holder !== newName) {
    const nextRoot = PROJECT_ROOT
    const restart = join(import.meta.dir, 'restart-gateway.ts')
    if (existsSync(restart)) {
      console.log(`[build] 8124 由 ${holder} 持有 → 重启网关为 ${newName}`)
      const r = Bun.spawnSync({
        cmd: [BUN_BIN, restart, builtPath],
        cwd: nextRoot,
        stdout: 'inherit',
        stderr: 'inherit',
      })
      if (r.exitCode !== 0) console.warn(`[build] 网关重启失败（exit ${r.exitCode}），可手动重跑模板`)
    } else {
      console.warn(`[build] 未找到网关重启模板（${restart}），跳过自动重启`)
    }
  }
}
