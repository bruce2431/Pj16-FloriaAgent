import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { isCustomizationDirEnabled } from '../../utils/customizationToggle.js'
import { computeNextCronRun, parseCronExpression } from '../../utils/cron.js'
import { getBuiltInAgents } from '../../tools/AgentTool/builtInAgents.js'
import { isDir, readJsonObject } from '../core/utils.js'

type Item = Record<string, unknown>

// 通用 frontmatter 解析：单行 key: value + `- item` 列表。agents/commands 与 skills 共用同一口径。
function parseFrontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return out
  let listKey = ''
  for (const line of m[1].split(/\r?\n/)) {
    const li = /^\s*-\s+(.+)$/.exec(line)
    if (li && listKey) {
      out[listKey] = out[listKey] ? out[listKey] + ', ' + li[1].trim() : li[1].trim()
      continue
    }
    const i = line.indexOf(':')
    if (i <= 0) {
      listKey = ''
      continue
    }
    const key = line.slice(0, i).trim()
    const val = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')
    out[key] = val
    listKey = val ? '' : key
  }
  return out
}

function parseSkillFrontmatter(text: string): { name: string; description: string; repo: string; icon: string } {
  const fm = parseFrontmatter(text)
  return {
    name: fm.name || '',
    description: fm.description || '',
    repo: fm.repo || fm.repository || '',
    icon: fm.icon || '',
  }
}

function relPath(baseDir: string, fp: string): string {
  return relative(baseDir, fp).split('\\').join('/')
}

function walkFiles(dir: string, filter: (name: string) => boolean, out: string[]): void {
  if (!isDir(dir)) return
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, filter, out)
    else if (e.isFile() && filter(e.name)) out.push(p)
  }
}

export function readSkillDir(skillsDir: string): Item[] {
  const out: Item[] = []
  if (!isDir(skillsDir)) return out
  for (const e of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue
    const dir = join(skillsDir, e.name)
    const fp = join(dir, 'SKILL.md')
    if (!existsSync(fp)) continue
    const fm = parseSkillFrontmatter(readFileSync(fp, 'utf8'))
    out.push({
      n: fm.name || e.name,
      d: fm.description,
      repo: fm.repo,
      icon: fm.icon,
      inst: 1,
      k: e.name,
      en: isCustomizationDirEnabled(dir) ? 1 : 0,
    })
  }
  return out
}

export function readPluginDir(pluginsDir: string): Item[] {
  const out: Item[] = []
  if (!isDir(pluginsDir)) return out
  for (const e of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'data' || e.name === 'marketplaces') continue
    const m = readJsonObject(join(pluginsDir, e.name, '.claude-plugin', 'plugin.json'))
    if (!m) continue
    const repoRaw = m.repository
    const repoField =
      typeof repoRaw === 'string'
        ? repoRaw
        : repoRaw && typeof repoRaw === 'object'
          ? String((repoRaw as Record<string, unknown>).url || '')
          : ''
    const homepage = typeof m.homepage === 'string' ? m.homepage : ''
    const repo = /^https?:\/\/github\.com\//i.test(repoField)
      ? repoField
      : /^https?:\/\/github\.com\//i.test(homepage)
        ? homepage
        : ''
    out.push({
      n: String(m.name || e.name),
      d: String(m.description || ''),
      v: String(m.version || ''),
      icon: typeof m.icon === 'string' ? m.icon : '',
      repo,
      inst: 1,
      k: e.name,
      en: isCustomizationDirEnabled(join(pluginsDir, e.name)) ? 1 : 0,
    })
  }
  return out
}

// 子代理：.claude/agents/**/*.md，frontmatter 必有 name/description 才计入（同 CLI 判据）。
export function readAgentsDir(agentsDir: string, baseDir: string, src: string): Item[] {
  const files: string[] = []
  walkFiles(agentsDir, (n) => n.toLowerCase().endsWith('.md'), files)
  const out: Item[] = []
  for (const fp of files) {
    const fm = parseFrontmatter(readFileSync(fp, 'utf8'))
    if (!fm.name || !fm.description) continue
    const path = relPath(baseDir, fp)
    out.push({
      n: fm.name,
      d: fm.description,
      k: path,
      model: fm.model || '',
      tools: fm.tools || fm.allowedTools || '',
      color: fm.color || '',
      src,
      path,
    })
  }
  return out
}

// 斜杠命令：.claude/commands/**/*.md；名称 = 相对路径（去扩展名、目录分隔改 `:`）。
export function readCommandsDir(commandsDir: string, baseDir: string, src: string): Item[] {
  const files: string[] = []
  walkFiles(commandsDir, (n) => n.toLowerCase().endsWith('.md'), files)
  const out: Item[] = []
  for (const fp of files) {
    const text = readFileSync(fp, 'utf8')
    const fm = parseFrontmatter(text)
    const rel = relPath(baseDir, fp)
    const n = rel.replace(/^\.claude\/commands\//, '').replace(/\.md$/i, '').split('/').join(':')
    out.push({
      n,
      d: fm.description || fm['argument-hint'] || '',
      k: rel,
      hint: fm['argument-hint'] || '',
      src,
      path: rel,
    })
  }
  return out
}

// 钩子：settings.json / settings.local.json 的 hooks 配置 + .claude/hooks 下的脚本文件。
export function readHookItems(baseDir: string, src: string): Item[] {
  const out: Item[] = []
  for (const name of ['settings.json', 'settings.local.json']) {
    const fp = join(baseDir, '.claude', name)
    const obj = readJsonObject(fp)
    const hooks = obj && obj.hooks
    if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) continue
    for (const [event, entries] of Object.entries(hooks as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue
      entries.forEach((entry, i) => {
        if (!entry || typeof entry !== 'object') return
        const e = entry as Record<string, unknown>
        const matcher = typeof e.matcher === 'string' ? e.matcher : ''
        const list = Array.isArray(e.hooks) ? e.hooks : []
        list.forEach((h, j) => {
          if (!h || typeof h !== 'object') return
          const hh = h as Record<string, unknown>
          const command = typeof hh.command === 'string' ? hh.command : ''
          const type = typeof hh.type === 'string' ? hh.type : ''
          const shortMatcher = matcher.length > 16 ? matcher.slice(0, 16) + '…' : matcher
          out.push({
            n: event + (matcher ? ' · ' + shortMatcher : ''),
            d: command || (type ? 'type: ' + type : '钩子'),
            k: `.claude/${name}#${event}#${i}#${j}`,
            event,
            matcher,
            command,
            timeout: hh.timeout != null ? String(hh.timeout) : '',
            src,
            path: `.claude/${name}`,
          })
        })
      })
    }
  }
  // 钩子脚本是实现物，不作为独立条目；同一配置只出一张卡。
  return out
}

// MCP：base 的 .mcp.json + 已安装插件的 .mcp.json。
export function readMcpItems(baseDir: string, src: string): Item[] {
  const out: Item[] = []
  const add = (name: string, cfg: unknown, path: string, scope: string) => {
    if (!cfg || typeof cfg !== 'object') return
    const c = cfg as Record<string, unknown>
    const command = typeof c.command === 'string' ? c.command : ''
    const args = Array.isArray(c.args) ? c.args.map(String).join(' ') : ''
    const url = typeof c.url === 'string' ? c.url : typeof c.serverUrl === 'string' ? c.serverUrl : ''
    const transport = command ? 'stdio' : url ? 'http' : typeof c.type === 'string' ? c.type : ''
    const detail = command ? [command, args].filter(Boolean).join(' ') : url
    out.push({ n: name, d: detail, k: `${path}#${name}`, transport, detail, src: scope, path })
  }
  const rootMcp = readJsonObject(join(baseDir, '.mcp.json'))
  const servers = rootMcp && rootMcp.mcpServers
  if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
    for (const [name, cfg] of Object.entries(servers as Record<string, unknown>)) add(name, cfg, '.mcp.json', src)
  }
  const pluginsDir = join(baseDir, '.claude', 'plugins')
  if (isDir(pluginsDir)) {
    for (const e of readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'data' || e.name === 'marketplaces') continue
      const pdir = join(pluginsDir, e.name)
      const mgr = readJsonObject(join(pdir, '.claude-plugin', 'plugin.json'))
      if (!mgr) continue
      const label = typeof mgr.name === 'string' ? mgr.name : e.name
      const pmcp = readJsonObject(join(pdir, '.mcp.json'))
      const ps = pmcp && pmcp.mcpServers
      if (ps && typeof ps === 'object' && !Array.isArray(ps)) {
        for (const [name, cfg] of Object.entries(ps as Record<string, unknown>)) {
          add(label + '/' + name, cfg, `.claude/plugins/${e.name}/.mcp.json`, '插件 ' + label)
        }
      }
    }
  }
  return out
}

// 内置子代理（general-purpose / statusline-setup / claude-code-guide 等，按特性开关生效）。
function readBuiltinAgents(): Item[] {
  return getBuiltInAgents().map((a) => ({
    n: a.agentType,
    d: a.whenToUse,
    k: 'built-in:' + a.agentType,
    model: a.model || '',
    tools: Array.isArray(a.tools) ? a.tools.join(', ') : '',
    src: '内置',
    path: 'built-in',
  }))
}

// 插件内子代理 / 命令。
function readPluginComponents(pluginsDir: string): { agents: Item[]; commands: Item[] } {
  const agents: Item[] = []
  const commands: Item[] = []
  if (!isDir(pluginsDir)) return { agents, commands }
  for (const e of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'data' || e.name === 'marketplaces') continue
    const pdir = join(pluginsDir, e.name)
    const mgr = readJsonObject(join(pdir, '.claude-plugin', 'plugin.json'))
    if (!mgr) continue
    const label = typeof mgr.name === 'string' ? mgr.name : e.name
    agents.push(...readAgentsDir(join(pdir, 'agents'), pdir, '插件 ' + label))
    commands.push(...readCommandsDir(join(pdir, 'commands'), pdir, '插件 ' + label))
  }
  return { agents, commands }
}

// 定时任务：<base>/.claude/scheduled_tasks.json（durable 任务；会话级任务不在盘上，网关不可见）。
const CRON_FILE_REL = '.claude/scheduled_tasks.json'

function readCronTaskFile(baseDir: string): { obj: Record<string, unknown>; tasks: Record<string, unknown>[] } {
  const obj = readJsonObject(join(baseDir, CRON_FILE_REL)) || {}
  const raw = Array.isArray(obj.tasks) ? obj.tasks : []
  const tasks = raw.filter((t): t is Record<string, unknown> => !!t && typeof t === 'object' && !Array.isArray(t))
  return { obj, tasks }
}

function cronNextAt(cron: string): string {
  const fields = parseCronExpression(cron)
  if (!fields) return ''
  const next = computeNextCronRun(fields, new Date())
  return next ? next.toISOString() : ''
}

export function readCronItems(baseDir: string, src: string): Item[] {
  const { tasks } = readCronTaskFile(baseDir)
  return tasks.map((t) => {
    const id = str(t.id)
    const cron = str(t.cron)
    const prompt = str(t.prompt)
    const recurring = t.recurring === true
    const permanent = t.permanent === true
    const summary = oneLine(prompt).slice(0, 80)
    return {
      n: summary || id,
      d: `${cron} · ${recurring ? '重复' : '单次'}${permanent ? ' · 内置' : ''}`,
      k: `${CRON_FILE_REL}#${id}`,
      id,
      cron,
      prompt,
      recurring,
      permanent,
      createdAt: typeof t.createdAt === 'number' ? new Date(t.createdAt).toISOString() : '',
      lastFiredAt: typeof t.lastFiredAt === 'number' ? new Date(t.lastFiredAt).toISOString() : '',
      nextAt: cronNextAt(cron),
      src,
      path: CRON_FILE_REL,
    }
  })
}

export function readConfigItems(baseDir: string, label = ''): {
  agents: Item[]
  commands: Item[]
  hooks: Item[]
  mcp: Item[]
  cron: Item[]
} {
  const src = label ? '项目 ' + label : '全局'
  const claudeDir = join(baseDir, '.claude')
  const comp = readPluginComponents(join(claudeDir, 'plugins'))
  const sortN = (a: Item, b: Item) => String(a.n).localeCompare(String(b.n))
  return {
    agents: [...readBuiltinAgents(), ...readAgentsDir(join(claudeDir, 'agents'), baseDir, src), ...comp.agents].sort(sortN),
    commands: [...readCommandsDir(join(claudeDir, 'commands'), baseDir, src), ...comp.commands].sort(sortN),
    hooks: readHookItems(baseDir, src).sort(sortN),
    mcp: readMcpItems(baseDir, src).sort(sortN),
    cron: readCronItems(baseDir, src).sort(sortN),
  }
}

// ---------- 四类配置的表单读写 ----------
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v))
const oneLine = (v: unknown): string => str(v).replace(/\s+/g, ' ').trim()

function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text)
  return m ? text.slice(m[0].length) : text
}

// 读单条（编辑表单用）：列表项 + 正文/参数/环境变量。
export function readConfigItem(baseDir: string, kind: string, key: string, label = ''): Item | null {
  const all = readConfigItems(baseDir, label) as Record<string, Item[]>
  const hit = (all[kind] || []).find((x) => x.k === key)
  if (!hit) return null
  const item: Item = { ...hit }
  if ((kind === 'agents' || kind === 'commands') && !key.startsWith('built-in:')) {
    const fp = join(baseDir, String(hit.path || ''))
    if (existsSync(fp)) item.body = stripFrontmatter(readFileSync(fp, 'utf8')).trim()
  }
  if (kind === 'mcp' && key.startsWith('.mcp.json#')) {
    const name = key.slice('.mcp.json#'.length)
    const obj = readJsonObject(join(baseDir, '.mcp.json'))
    const servers = obj && obj.mcpServers
    if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
      const cfg = (servers as Record<string, unknown>)[name]
      if (cfg && typeof cfg === 'object') {
        const c = cfg as Record<string, unknown>
        item.command = typeof c.command === 'string' ? c.command : ''
        item.args = Array.isArray(c.args) ? c.args.map(String) : []
        item.url = typeof c.url === 'string' ? c.url : typeof c.serverUrl === 'string' ? c.serverUrl : ''
        item.env = c.env && typeof c.env === 'object' && !Array.isArray(c.env) ? c.env : {}
      }
    }
  }
  return item
}

function writeFileEnsured(fp: string, text: string): void {
  mkdirSync(dirname(fp), { recursive: true })
  writeFileSync(fp, text, 'utf8')
}

// 保存（新建 key='' / 编辑传原 key）。插件目录与内置条目只读。
export function saveConfigItem(
  baseDir: string,
  kind: string,
  key: string,
  fields: Record<string, unknown>,
): { key: string } {
  const name = str(fields.name).trim()
  if (kind === 'agents') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw new Error('名称只能用字母、数字、下划线、短横线，且以字母数字开头')
    const desc = oneLine(fields.description)
    if (!desc) throw new Error('描述不能为空')
    const editPath = key && key.startsWith('.claude/agents/') ? key : ''
    if (key && !editPath) throw new Error('内置/插件子代理不可编辑')
    const path = editPath || `.claude/agents/${name}.md`
    const fp = join(baseDir, path)
    if (!editPath && existsSync(fp)) throw new Error('已存在同名子代理：' + name)
    const fm = ['---', 'name: ' + name, 'description: ' + desc]
    const model = oneLine(fields.model)
    const tools = oneLine(fields.tools)
    const color = oneLine(fields.color)
    if (model) fm.push('model: ' + model)
    if (tools) fm.push('tools: ' + tools)
    if (color) fm.push('color: ' + color)
    fm.push('---')
    const body = str(fields.body).replace(/\r\n/g, '\n').trim()
    writeFileEnsured(fp, fm.join('\n') + '\n\n' + body + '\n')
    return { key: path }
  }
  if (kind === 'commands') {
    const raw = name.replace(/:/g, '/')
    const segs = raw.split('/').filter(Boolean)
    if (!segs.length || segs.some((s) => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s) || s === '..')) {
      throw new Error('命令名只能用字母、数字、点、下划线、短横线，可用 / 或 : 分层')
    }
    const editPath = key && key.startsWith('.claude/commands/') ? key : ''
    if (key && !editPath) throw new Error('插件命令不可编辑')
    const path = editPath || `.claude/commands/${segs.join('/')}.md`
    const fp = join(baseDir, path)
    if (!editPath && existsSync(fp)) throw new Error('已存在同名命令：' + name)
    const fm: string[] = []
    const desc = oneLine(fields.description)
    const hint = oneLine(fields.hint)
    if (desc) fm.push('description: ' + desc)
    if (hint) fm.push('argument-hint: ' + hint)
    const body = str(fields.body).replace(/\r\n/g, '\n').trim()
    writeFileEnsured(fp, (fm.length ? '---\n' + fm.join('\n') + '\n---\n\n' : '') + body + '\n')
    return { key: path }
  }
  if (kind === 'hooks') {
    const EVENTS = ['PreToolUse', 'PostToolUse', 'Notification', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'PreCompact', 'SessionStart', 'SessionEnd']
    const event = oneLine(fields.event)
    if (!EVENTS.includes(event)) throw new Error('未知钩子事件：' + (event || '(空)'))
    const command = str(fields.command).replace(/\r\n/g, '\n').trim()
    if (!command) throw new Error('钩子命令不能为空')
    const matcher = oneLine(fields.matcher)
    const timeoutRaw = oneLine(fields.timeout)
    let timeout: number | undefined
    if (timeoutRaw) {
      const n = Number(timeoutRaw)
      if (!Number.isInteger(n) || n <= 0) throw new Error('超时需为正整数秒')
      timeout = n
    }
    const m = /^\.claude\/(settings(?:\.local)?\.json)#([^#]+)#(\d+)#(\d+)$/.exec(key)
    const sfName = m ? m[1] : 'settings.json'
    const fp = join(baseDir, '.claude', sfName)
    const obj = readJsonObject(fp) || {}
    const hooks = obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks) ? (obj.hooks as Record<string, unknown>) : {}
    if (m) {
      const ev = m[2]
      const i = Number(m[3])
      const j = Number(m[4])
      const list = hooks[ev]
      const entry = Array.isArray(list) ? list[i] : null
      const inner = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).hooks : null
      const hookObj = Array.isArray(inner) ? inner[j] : null
      if (!hookObj || typeof hookObj !== 'object') throw new Error('原钩子条目已变化，请刷新后重试')
      if (matcher) (entry as Record<string, unknown>).matcher = matcher
      else delete (entry as Record<string, unknown>).matcher
      const h = hookObj as Record<string, unknown>
      h.type = 'command'
      h.command = command
      if (timeout) h.timeout = timeout
      else delete h.timeout
    } else {
      const list = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []
      const h: Record<string, unknown> = { type: 'command', command }
      if (timeout) h.timeout = timeout
      list.push(matcher ? { matcher, hooks: [h] } : { hooks: [h] })
      hooks[event] = list
    }
    obj.hooks = hooks
    writeFileEnsured(fp, JSON.stringify(obj, null, 2) + '\n')
    return { key: `.claude/${sfName}#${event}#${m ? m[3] : (hooks[event] as unknown[]).length - 1}#${m ? m[4] : 0}` }
  }
  if (kind === 'mcp') {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error('服务器名只能用字母、数字、点、下划线、短横线')
    const editKey = key && key.startsWith('.mcp.json#') ? key : ''
    if (key && !editKey) throw new Error('插件 MCP 配置不可编辑')
    const transport = oneLine(fields.transport) || 'stdio'
    const command = oneLine(fields.command)
    const url = oneLine(fields.url)
    if (transport === 'stdio' ? !command : !url) throw new Error(transport === 'stdio' ? 'stdio 需要填写命令' : 'http 需要填写 URL')
    const fp = join(baseDir, '.mcp.json')
    const obj = readJsonObject(fp) || {}
    const servers = obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
      ? (obj.mcpServers as Record<string, unknown>)
      : {}
    if (editKey) {
      const old = editKey.slice('.mcp.json#'.length)
      if (old !== name && servers[old] !== undefined) delete servers[old]
    } else if (servers[name] !== undefined) {
      throw new Error('已存在同名 MCP 服务器：' + name)
    }
    const cfg: Record<string, unknown> = {}
    if (transport === 'stdio') {
      cfg.command = command
      const args = str(fields.args).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      if (args.length) cfg.args = args
    } else {
      cfg.url = url
    }
    const env: Record<string, string> = {}
    for (const line of str(fields.env).split(/\r?\n/)) {
      const t = line.trim()
      if (!t) continue
      const i = t.indexOf('=')
      if (i <= 0) throw new Error('环境变量需写成 KEY=VALUE：' + t)
      env[t.slice(0, i).trim()] = t.slice(i + 1).trim()
    }
    if (Object.keys(env).length) cfg.env = env
    servers[name] = cfg
    obj.mcpServers = servers
    writeFileEnsured(fp, JSON.stringify(obj, null, 2) + '\n')
    return { key: `.mcp.json#${name}` }
  }
  if (kind === 'cron') {
    const cron = oneLine(fields.cron)
    if (!parseCronExpression(cron)) throw new Error('cron 表达式非法（5 字段：分 时 日 月 周）')
    const prompt = str(fields.prompt).replace(/\r\n/g, '\n').trim()
    if (!prompt) throw new Error('提示词不能为空')
    const recurring = fields.recurring === true || fields.recurring === '1' || fields.recurring === 'true'
    const m = /^\.claude\/scheduled_tasks\.json#(.+)$/.exec(key)
    if (key && !m) throw new Error('该任务不可编辑')
    const fp = join(baseDir, CRON_FILE_REL)
    const { obj, tasks } = readCronTaskFile(baseDir)
    if (m) {
      const t = tasks.find((x) => str(x.id) === m[1])
      if (!t) throw new Error('原任务已变化，请刷新后重试')
      t.cron = cron
      t.prompt = prompt
      if (recurring) t.recurring = true
      else delete t.recurring
      writeFileEnsured(fp, JSON.stringify({ ...obj, tasks }, null, 2) + '\n')
      return { key: `${CRON_FILE_REL}#${m[1]}` }
    }
    const id = randomUUID().slice(0, 8)
    tasks.push({ id, cron, prompt, createdAt: Date.now(), ...(recurring ? { recurring: true } : {}) })
    writeFileEnsured(fp, JSON.stringify({ ...obj, tasks }, null, 2) + '\n')
    return { key: `${CRON_FILE_REL}#${id}` }
  }
  throw new Error('未知配置类型：' + kind)
}

// 删除（当前仅定时任务支持）：按 key 从 scheduled_tasks.json 移除。
export function removeConfigItem(baseDir: string, kind: string, key: string): void {
  if (kind !== 'cron') throw new Error('该类型不支持删除')
  const m = /^\.claude\/scheduled_tasks\.json#(.+)$/.exec(key)
  if (!m) throw new Error('该任务不可删除')
  const { obj, tasks } = readCronTaskFile(baseDir)
  const next = tasks.filter((t) => str(t.id) !== m[1])
  if (next.length === tasks.length) throw new Error('任务不存在（可能已删除）')
  writeFileEnsured(join(baseDir, CRON_FILE_REL), JSON.stringify({ ...obj, tasks: next }, null, 2) + '\n')
}

export function listPlugins(root: string): Record<string, unknown> {
  const pluginsDir = join(root, '.claude', 'plugins')
  const skillsDir = join(root, '.claude', 'skills')

  const personalPlugins = readPluginDir(pluginsDir)
  const personalSkills = readSkillDir(skillsDir)

  const sortN = (a: Item, b: Item) => String(a.n).localeCompare(String(b.n))
  personalPlugins.sort(sortN)
  personalSkills.sort(sortN)

  const extras = readConfigItems(root)

  return {
    workspace: root,
    plugins: { personal: personalPlugins },
    skills: { personal: personalSkills },
    agents: { personal: extras.agents },
    commands: { personal: extras.commands },
    hooks: { personal: extras.hooks },
    mcp: { personal: extras.mcp },
    cron: { personal: extras.cron },
  }
}
