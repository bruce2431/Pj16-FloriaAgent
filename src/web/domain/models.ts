import {
  getGlobalActiveModel,
  getGlobalActiveProviderConfig,
  isToolBoundModel,
  loadCredentials,
} from '../../utils/credentials/pool.js'
import type { ProviderConfig } from '../../utils/credentials/types.js'
import { modelSupportsVision } from '../../utils/model/vision.js'
import { getSettingsFilePathForSource, getSettingsForSource } from '../../utils/settings/settings.js'
import type { SettingsJson } from '../../utils/settings/types.js'
import { pendingModelSwitch, recordSessionModelLaunch } from '../core/state.js'
import { routeToClient } from '../gateway/transport.js'

export function applyPendingModelSwitch(sid: string): void {
  const intent = pendingModelSwitch.get(sid)
  if (!intent) return
  if (!routeToClient(sid, { type: 'model', value: intent.model, provider: intent.provider ?? null })) return
  intent.sentAt = Date.now()
  recordSessionModelLaunch(sid, intent.model, intent.provider)
  console.log(`[gateway] /clients 注册补投模型切换 sid=${sid} model=${intent.model}`)
}

const MODEL_ENV_KEYS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
]

const MODEL_PROVIDER_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  anthropic: 'Claude · Anthropic',
  claude: 'Claude · Anthropic',
  openai: 'OpenAI',
  qwen: 'Qwen · 通义千问',
  dashscope: 'Qwen · 通义千问',
  gemini: 'Google Gemini',
  glm: '智谱 GLM',
  moonshot: 'Moonshot Kimi',
  openrouter: 'OpenRouter',
}

function modelProviderLabel(name: string): string {
  return MODEL_PROVIDER_LABELS[name.toLowerCase()] || name
}

export function listModels(root: string): Record<string, unknown> {
  const settings = getSettingsForSource('userSettings') ?? ({} as SettingsJson)
  const items: Array<{ k: string; v: string; src: string }> = []
  if (settings.model !== undefined) items.push({ k: 'model', v: String(settings.model), src: 'settings.json' })
  const env0 = settings.env && typeof settings.env === 'object' ? (settings.env as Record<string, unknown>) : {}
  const seen = new Set(items.map((i) => i.k))
  for (const k of MODEL_ENV_KEYS) {
    if (env0[k] !== undefined && !seen.has(k)) {
      items.push({ k, v: String(env0[k]), src: 'settings.json → env' })
      seen.add(k)
    }
  }
  for (const k of MODEL_ENV_KEYS) {
    if (process.env[k] !== undefined && !seen.has(k)) {
      items.push({ k, v: String(process.env[k]), src: '进程环境变量' })
      seen.add(k)
    }
  }
  const creds = loadCredentials()
  const poolRows: Array<{
    k: string
    v: string
    src: string
    vision?: boolean
    provider?: string
    providerId?: string
    effortLevels?: string[]
  }> = []
  // 同一模型 ID 可被多个供应商声明：按 (供应商, 模型) 逐条下发，k 全局唯一；跨供应商不再去重。
  // poolModelIds 仅用于过滤 settings/env 里与池内同名的条目（保持原行为）。
  const poolModelIds = new Set<string>()
  for (const [name, cfg0] of Object.entries(creds.providers)) {
    const cfg = (cfg0 && typeof cfg0 === 'object' ? cfg0 : {}) as Record<string, unknown>
    const models = Array.isArray(cfg.models) ? (cfg.models as string[]) : []
    const mv =
      cfg.modelVision && typeof cfg.modelVision === 'object' ? (cfg.modelVision as Record<string, unknown>) : {}
    const effLv = Array.isArray(cfg.effortLevels)
      ? (cfg.effortLevels as unknown[]).map((s) => String(s).toLowerCase().trim()).filter(Boolean)
      : undefined
    const label = modelProviderLabel(name)
    const seenInProvider = new Set<string>()
    for (const m of models) {
      if (seenInProvider.has(m)) continue
      seenInProvider.add(m)
      if (isToolBoundModel(name, cfg as unknown as ProviderConfig, m)) continue
      poolModelIds.add(m)
      poolRows.push({
        k: `${name}::${m}`,
        v: m,
        src: `凭据池·${label}`,
        vision: mv[m] === true,
        provider: label,
        providerId: name,
        ...(effLv && effLv.length ? { effortLevels: effLv } : {}),
      })
    }
  }
  const cfgItems = items.filter((it) => !poolModelIds.has(it.v))
  const activeModel = getGlobalActiveModel()
  const activeCfg = getGlobalActiveProviderConfig()
  return {
    workspace: root,
    model: activeModel ?? (settings.model !== undefined ? String(settings.model) : null),
    vision: activeModel ? modelSupportsVision(activeModel) : false,
    activeProvider: creds.activeProvider || null,
    activeModel,
    providerModels:
      activeCfg && Array.isArray(activeCfg.models)
        ? (activeCfg.models as string[]).filter((m) => !isToolBoundModel(creds.activeProvider, activeCfg, m))
        : [],
    effortLevel: settings.effortLevel !== undefined ? String(settings.effortLevel) : null,
    source: getSettingsFilePathForSource('userSettings') ?? null,
    items: [...poolRows, ...cfgItems],
  }
}

const CATALOG_TIMEOUT_MS = 9000

function catalogUrls(cfg: ProviderConfig): string[] {
  const base = String(cfg.baseUrl || '').replace(/\/+$/, '')
  if (!base) return []
  if (cfg.protocol === 'openai-chat') return [base + '/models']
  const out = [base + '/v1/models']
  const stripped = base.replace(/\/api\/anthropic$/, '').replace(/\/anthropic$/, '')
  if (stripped !== base) out.push(stripped + '/v1/models')
  return [...new Set(out)]
}

type CatalogModel = { id: string; name?: string; owner?: string }

// owned_by（OpenAI 风格）/ owner（部分网关）标出上游厂商，用于按协议过滤发现列表
function normalizeCatalogModels(json: unknown): CatalogModel[] {
  const obj = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>
  const arr = Array.isArray(obj.data) ? obj.data : Array.isArray(obj.models) ? obj.models : []
  const out: CatalogModel[] = []
  const seen = new Set<string>()
  for (const raw of arr) {
    const it = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    let id = String(it.id || it.name || '').trim()
    if (!id) continue
    if (id.startsWith('models/')) id = id.slice(7)
    if (seen.has(id)) continue
    seen.add(id)
    const dn =
      typeof it.display_name === 'string'
        ? it.display_name
        : typeof it.name === 'string' && it.name !== id
          ? it.name
          : undefined
    const ownerRaw = it.owned_by !== undefined ? it.owned_by : it.owner
    const owner = typeof ownerRaw === 'string' ? ownerRaw.trim().toLowerCase() : ''
    out.push({ id, ...(dn ? { name: dn } : {}), ...(owner ? { owner } : {}) })
  }
  return out
}

async function fetchCatalogModels(url: string, key: string): Promise<CatalogModel[]> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), CATALOG_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${key}`,
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        Accept: 'application/json',
      },
      signal: ctl.signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return normalizeCatalogModels(await res.json())
  } finally {
    clearTimeout(timer)
  }
}

export async function listProviderCatalog(name: string): Promise<Record<string, unknown>> {
  const creds = loadCredentials()
  const providers = creds.providers as Record<string, ProviderConfig>
  const cfg = providers[name]
  if (!cfg) return { provider: name, ok: false, error: 'provider not found', enabled: [], models: [] }
  const enabled = Array.isArray(cfg.models) ? (cfg.models as unknown[]).map(String) : []
  const keys = (Array.isArray(cfg.keys) ? cfg.keys : [])
    .filter((k) => k && typeof k.value === 'string' && k.value && !k.exhausted)
    .map((k) => k.value)
  let discovered: CatalogModel[] = []
  let usedUrl: string | null = null
  let firstError = ''
  outer: for (const url of catalogUrls(cfg)) {
    for (const key of keys) {
      try {
        const list = await fetchCatalogModels(url, key)
        usedUrl = url
        if (list.length) {
          discovered = list
          break outer
        }
      } catch (e) {
        if (!firstError) firstError = e instanceof Error ? e.message : String(e)
      }
    }
  }
  // 发现列表按供应商协议过滤（启用列表 cfg.models 不动）：
  // - openai-chat 端点：原样保留（端点本身只列其支持的模型）；
  // - Anthropic 协议端点：网关可能回整站全量模型（如 qcode 的 /v1/models 列 claude/gpt/glm/…），
  //   但 /v1/messages 只服务 claude；按 owned_by === 'anthropic' 过滤，缺失 owner 时退回 claude 前缀判定。
  //   过滤后为空则退回未过滤结果，避免目录空白。
  if (discovered.length && cfg.protocol !== 'openai-chat') {
    const anthropicOnly = discovered.filter((m) =>
      m.owner ? m.owner === 'anthropic' : /^claude[-.]/i.test(m.id),
    )
    if (anthropicOnly.length) discovered = anthropicOnly
  }
  const merged: Array<{ id: string; name?: string; enabled: boolean; vision: boolean; tool: boolean }> = []
  const seen = new Set<string>()
  for (const id of enabled) {
    if (seen.has(id)) continue
    seen.add(id)
    merged.push({
      id,
      enabled: true,
      vision: !!(cfg.modelVision && cfg.modelVision[id] === true),
      tool: isToolBoundModel(name, cfg, id),
    })
  }
  for (const it of discovered) {
    if (seen.has(it.id)) continue
    seen.add(it.id)
    merged.push({
      id: it.id,
      ...(it.name ? { name: it.name } : {}),
      enabled: false,
      vision: !!(cfg.modelVision && cfg.modelVision[it.id] === true),
      tool: isToolBoundModel(name, cfg, it.id),
    })
  }
  return {
    provider: name,
    ok: discovered.length > 0,
    url: usedUrl,
    error: discovered.length ? null : firstError || '未发现模型清单端点',
    enabled,
    models: merged,
  }
}
