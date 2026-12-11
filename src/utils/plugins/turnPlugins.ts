/**
 * 回合内热启用：用户 @ 点名的停用插件/技能只在**该回合**内对 agent 生效。
 *
 * 启用态（目录内 `.disabled`）只控制会话启动时的默认暴露面；消息里的
 * `[插件:名称]` 令牌（web 的 @ 提及序列化，技能同用该前缀）是显式点名，
 * 本模块只维护「本回合点名的目录」这一份登记；启用判据的唯一消费点是
 * `utils/customizationToggle.ts` 的 `isCustomizationDirEnabled`（登记命中即短路为启用），
 * 插件装配与技能目录扫描都走它。
 *
 * 生命周期 = `executeUserInput` 的 try/finally：回合开始解析并 set，随后调
 * `refreshActivePlugins` 重装配（与 `/reload-plugins` 同链：命令/技能/agents/hooks/MCP/LSP）；
 * 回合结束 clear 后再装配一次，回到停用态。
 */

import { readdir, readFile } from 'fs/promises'
import { join, resolve } from 'path'
import { getOriginalCwd } from '../../bootstrap/state.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import { parseFrontmatter } from '../frontmatterParser.js'
import { getProjectDirsUpToHome } from '../markdownConfigLoader.js'
import { getPluginsDirectory } from './pluginDirectories.js'

const exposedPaths = new Set<string>()

/** 该目录是否被本回合 @ 点名热启用（`isCustomizationDirEnabled` 的短路判据）。 */
export function isTurnExposedPath(dir: string): boolean {
  return exposedPaths.size > 0 && exposedPaths.has(resolve(dir))
}

export function setTurnExposedPaths(dirs: readonly string[]): void {
  exposedPaths.clear()
  for (const dir of dirs) exposedPaths.add(resolve(dir))
}

export function clearTurnExposedPaths(): void {
  exposedPaths.clear()
}

/** `[名称](floria:plugin|skill/<名称>)` 链接取名称（当前唯一源码格式）。 */
const PLUGIN_LINK_RE = /\[(?:\\.|[^\]\\]){1,200}\]\(floria:(?:plugin|skill)\/[^)\s]+\)/g
/** 旧令牌 `[插件:名称]`：只读兼容历史消息，新消息不再产生。 */
const PLUGIN_TOKEN_RE = /\[(?:插件|技能):([^\]\n]{1,200})\]/g

export function parseTurnExposedNames(text: string): string[] {
  const names = new Set<string>()
  const src = String(text || '')
  for (const m of src.matchAll(PLUGIN_LINK_RE)) {
    const hit = /\]\(floria:(?:plugin|skill)\/([^)\s]+)\)$/.exec(m[0])
    if (!hit) continue
    let name = hit[1]
    try { name = decodeURIComponent(name) } catch { /* 非法编码原样 */ }
    if (name) names.add(name.trim())
  }
  for (const m of src.matchAll(PLUGIN_TOKEN_RE)) {
    const name = m[1]?.trim()
    if (name) names.add(name)
  }
  return [...names]
}

async function readManifestName(dir: string): Promise<string | null> {
  try {
    const raw = await readFile(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')
    const m = JSON.parse(raw) as { name?: unknown }
    return typeof m.name === 'string' && m.name ? m.name : null
  } catch {
    return null
  }
}

async function readSkillName(dir: string): Promise<string | null> {
  try {
    const md = await readFile(join(dir, 'SKILL.md'), 'utf8')
    const name = parseFrontmatter(md).frontmatter?.name
    return typeof name === 'string' && name.trim() ? name.trim() : null
  } catch {
    return null
  }
}

/**
 * 从一条用户输入解析出台词里点名的插件/技能目录（名称匹配清单名或目录名）。
 * 已启用的目录也照常返回：调用方先按启用判据筛掉它们，只有停用项才需要登记 +
 * 重装配（避免每条 @ 插件消息都触发一次全量 reload）。
 */
export async function resolveTurnExposedPaths(
  text: string,
  extraNames: readonly string[] = [],
): Promise<string[]> {
  const names = new Set(parseTurnExposedNames(text))
  for (const raw of extraNames) {
    const name = raw.trim()
    if (name) names.add(name)
  }
  if (names.size === 0) return []

  const found = new Set<string>()

  // 就地插件：<便携根>/.claude/plugins/<name>/（与 loadSkillsDirPlugins 同一发现口径）
  const pluginsDir = getPluginsDirectory()
  let pluginEntries
  try {
    pluginEntries = await readdir(pluginsDir, { withFileTypes: true })
  } catch {
    pluginEntries = []
  }
  for (const entry of pluginEntries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    if (entry.name === 'data' || entry.name === 'marketplaces') continue
    const dir = join(pluginsDir, entry.name)
    const manifestName = await readManifestName(dir)
    if (!manifestName) continue
    if (!names.has(manifestName) && !names.has(entry.name)) continue
    found.add(dir)
  }

  // 技能目录：便携根 .claude/skills + 项目 .claude/skills（与 getSkillDirCommands 同源）
  const skillBases = [
    join(getClaudeConfigHomeDir(), 'skills'),
    ...getProjectDirsUpToHome('skills', getOriginalCwd()),
  ]
  for (const base of skillBases) {
    let entries
    try {
      entries = await readdir(base, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const dir = join(base, entry.name)
      // 带 .claude-plugin 的目录是插件，由上一段处理
      const skillName = await readSkillName(dir)
      if (!skillName) continue
      if (!names.has(skillName) && !names.has(entry.name)) continue
      found.add(dir)
    }
  }

  return [...found]
}
