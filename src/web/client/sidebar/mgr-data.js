// 管理视图数据源（插件/技能清单 + 模型配置/供应商判定）（2026-09-10 web-src 模块化切割自 app.js v287；
// 2026-10-10 模型卡删除后 MODELS 一族只服务输入栏模型 seat，应用目录改由 engine/registry.js 持有；
// 唯一手改处，web/app.js 为生成物）

import { hideGate } from '../engine/auth.js'
import { needToken, apiUrl } from '../engine/gateway.js'
import { loadModelCur, saveModelCur, applySessionEffort, MODEL_CUR, renderModelSeat } from '../inputbar/model-select.js'
import { state } from '../engine/state.js'
import { refreshCard } from '../engine/registry.js'
/* @module sidebar/mgr-data.js */
  // ---------- 管理视图数据源（2026-08-15 起接后端 /gateway/plugins：只列本地已安装插件/技能） ----------
  // 结构镜像后端返回：{ plugins:{personal}, skills:{personal} }，每项 {n, d, v, k, en}。
  // 首次进入管理视图 fetch，刷新按钮 force 重新拉取；失败显示错误 + 重试（不回落假数据）。
  let MGR = null
  // 工作区根清单（不带 label）：@ 搜索、hero 插件行、chip 图标只认全局件，与项目管理视图的 MGR 分离——
  // 否则进入项目上下文后 MGR 只含项目件，全局技能（如 Dreaming）会被顶掉、搜索不可见。
  let GLOBAL_MGR = null
  let GLOBAL_MGR_LOADING = false
  let MGR_LABEL = '' // MGR 当前所属项目（'' = 工作区根）
  let MGR_LOADING = false
  let MGR_ERR = ''
  // 按项目取清单：选中项目 → GET /gateway/plugins?label=（只扫 <Pj>/.claude/{plugins,skills}）；
  // 全局（''）→ 工作区根清单。结构统一成 {plugins:{personal}, skills:{personal}} 供插件卡消费。
  async function loadMgrData(force) {
    const label = state.workProj || ''
    if (MGR && MGR_LABEL === label && !force) return MGR
    if (needToken()) return null // token 门锁定态：不发起数据请求（hideGate 解锁后刷新）
    MGR_LOADING = true
    MGR_ERR = ''
    MGR = null // 换项目/强制刷新先清旧表，避免短暂展示别的项目条目
    MGR_LABEL = label
    refreshCard('plugins')
    try {
      const res = await fetch(apiUrl('/gateway/plugins' + (label ? '?label=' + encodeURIComponent(label) : '')))
      const data = await res.json()
      if (label) {
        if (!data || !Array.isArray(data.plugins) || !Array.isArray(data.skills)) {
          throw new Error((data && data.error) || 'bad response')
        }
        const personal = (arr) => ({ personal: Array.isArray(arr) ? arr : [] })
        MGR = {
          workspace: '',
          label,
          plugins: { personal: data.plugins },
          skills: { personal: data.skills },
          agents: personal(data.agents),
          commands: personal(data.commands),
          hooks: personal(data.hooks),
          mcp: personal(data.mcp),
          cron: personal(data.cron),
        }
      } else {
        if (!data || !data.plugins || !data.skills) throw new Error(data.error || 'bad response')
        MGR = data
      }
    } catch (e) {
      MGR_ERR = e.message || String(e)
    } finally {
      MGR_LOADING = false
      refreshCard('plugins')
    }
    return MGR
  }
  // 工作区根清单：始终不带 label，一次拉取进程内复用（force 重取）。失败记空表，下次重试。
  async function loadGlobalMgrData(force) {
    if (GLOBAL_MGR && !force) return GLOBAL_MGR
    if (GLOBAL_MGR_LOADING) return GLOBAL_MGR
    if (needToken()) return null // token 门锁定态：hideGate 后补拉
    GLOBAL_MGR_LOADING = true
    try {
      const res = await fetch(apiUrl('/gateway/plugins'))
      const data = await res.json()
      if (!data || !data.plugins || !data.skills) throw new Error((data && data.error) || 'bad response')
      GLOBAL_MGR = data
    } catch {
      // 保持 null；调用方按空表渲染，下次打开工具栏再试
    } finally {
      GLOBAL_MGR_LOADING = false
    }
    return GLOBAL_MGR
  }
  // 项目插件/技能清单（work 插件 tab 直用，不缓存——启停后要拿服务端真值）。
  async function loadProjectPlugins(label) {
    if (!label) return { plugins: [], skills: [] }
    const res = await fetch(apiUrl('/gateway/plugins?label=' + encodeURIComponent(label)))
    const data = await res.json()
    if (!data || !Array.isArray(data.plugins) || !Array.isArray(data.skills)) {
      throw new Error((data && data.error) || 'bad response')
    }
    return { plugins: data.plugins, skills: data.skills }
  }
  // 项目插件/技能按 label 的进程内缓存（@ 搜索、+ 工具栏、hero 行、摘要共用一份）：
  // {plugins, skills, loaded, loading, err}。一次请求同时填两类，避免同端点重复拉取。
  const PROJ_CATALOG = new Map()
  function projCatalogOf(label) {
    if (!label) return { plugins: [], skills: [], loaded: true, loading: false, err: '' }
    let r = PROJ_CATALOG.get(label)
    if (!r) { r = { plugins: [], skills: [], loaded: false, loading: false, err: '' }; PROJ_CATALOG.set(label, r) }
    return r
  }
  // 同一 label 只发一次请求（在途期间复用同一 Promise），失败记 err 并在下次调用时重试。
  function ensureProjectCatalog(label) {
    const r = projCatalogOf(label)
    if (!label || r.loaded || r.loading) return Promise.resolve(r)
    r.loading = true
    r.err = ''
    return loadProjectPlugins(label)
      .then((data) => { r.plugins = data.plugins; r.skills = data.skills; r.loaded = true })
      .catch((e) => { r.err = (e && e.message) || String(e) })
      .then(() => { r.loading = false; return r })
  }
  // 模型配置数据源（/gateway/models：便携根 settings.json 的 model + 模型类环境变量；只读展示）
  let MODELS = null
  let MODELS_LOADING = false
  let MODELS_ERR = ''
  async function loadModelsData(force) {
    if (MODELS && !force) return MODELS
    if (needToken()) return null // token 门锁定态：不发起数据请求
    MODELS_LOADING = true
    MODELS_ERR = ''
    try {
      const res = await fetch(apiUrl('/gateway/models'))
      const data = await res.json()
      if (!data || !('model' in data)) throw new Error(data.error || 'bad response')
      MODELS = data
      // 与凭据池真实状态对齐（CLI 同源）：provider=activeProvider；effortLevel=settings.effortLevel。
      // model 优先级分两态（2026-09-19 修正「CLI 已切、web 底栏保留上一个」）：
      //   会话内（state.currentHash 非空）：本地 MODEL_CUR 最高——它由 /gateway/session（CLI 上报）
      //     与 SSE model 事件写入，是本会话的权威值；localStorage(saved) 是上次刷新残留，最低。
      //     旧实现把 saved 放最高，刷新即用陈旧值压掉网关真实模型（用户看到的「保留上一个」）。
      //   非会话态（列表/home）：无会话权威，按网关 activeModel → 便携根 settings.model → saved。
      const saved = loadModelCur()
      const inSession = !!state.currentHash
      setModelCur({
        provider: data.activeProvider || (saved ? saved.provider : '') || MODEL_CUR.provider,
        model: inSession
          ? MODEL_CUR.model || data.activeModel || (data.model ? String(data.model) : '') || (saved && saved.model) || ''
          : data.activeModel || (data.model ? String(data.model) : '') || (saved && saved.model) || MODEL_CUR.model,
        // effortLevel 只认网关真值（settings.json 落盘态）：网关返回 null/缺省 = 未设置 →
        // undefined（CLI 同源显示默认）。**不回落 localStorage**——陈旧 saved 会让座显报低档
        // 而 CLI 实际跑默认档（2026-10-24 用户实报「web 显示 low、CLI 是 high」的根因）。
        // 2026-11-06 会话隔离（C）：settings.json 的 effortLevel 是**全局默认**，会话内档位归属
        // 该会话（/gateway/session.effort 上报）——会话态下不得用全局默认覆盖座显。
        effortLevel: inSession
          ? MODEL_CUR.effortLevel
          : (data.effortLevel != null ? String(data.effortLevel) : undefined),
      })
      saveModelCur()
      // 全局默认到达后，会话档位按最近上报重算一次（无参 = 只重算、不改归属）
      if (inSession) applySessionEffort()
    } catch (e) {
      // 2026-08-25 竞态防护：若期间已有一次成功加载（如 hideGate 用新 token 补拉已先落地），
      // 此陈旧失败（典型：gate 前空 token 的 401）不覆盖已就绪数据，避免把成功态又标成错误。
      if (!MODELS) MODELS_ERR = e.message || String(e)
    } finally {
      MODELS_LOADING = false
      renderModelSeat() // 2026-08-25 模型数据落地后刷新输入栏模型 seat（含 hideGate 补拉场景）
    }
    return MODELS
  }
  // 色块取色（mgrColor）已随管理页通用 UI 收进 @floria/web 包（mgr.color），本层不再持有第二份调色板。
  // 供应商判定（2026-10-05 自 views/cards/models/models-card.js 迁入数据层——模型卡与输入栏模型菜单
  // 共用唯一一份；卡片去兄弟子系统横向依赖后经此取用）。key 优先（模型类环境变量名带供应商前缀），
  // 通用 model 键或未命中则按模型串前缀。
  const MODEL_PROVIDER_KEYS = [
    [/^ANTHROPIC_/, 'Claude · Anthropic'],
    [/^OPENAI_/, 'OpenAI'],
    [/^GEMINI_/, 'Google Gemini'],
    [/^DEEPSEEK_/, 'DeepSeek'],
    [/^QWEN_/, 'Qwen · 通义千问'],
    [/^DASHSCOPE_/, 'Qwen · 通义千问'],
    [/^GLM_/, '智谱 GLM'],
    [/^MOONSHOT_/, 'Moonshot Kimi'],
    [/^OPENROUTER_/, 'OpenRouter'],
  ]
  function modelProviderOf(it) {
    const k = String(it.k || '')
    const v = String(it.v || '')
    if (k !== 'model') {
      for (const [re, name] of MODEL_PROVIDER_KEYS) if (re.test(k)) return name
    }
    const vl = v.toLowerCase()
    if (vl.startsWith('claude')) return 'Claude · Anthropic'
    if (vl.startsWith('deepseek')) return 'DeepSeek'
    if (vl.startsWith('qwen')) return 'Qwen · 通义千问'
    if (vl.startsWith('gpt') || vl.startsWith('o1') || vl.startsWith('o3')) return 'OpenAI'
    if (vl.startsWith('gemini')) return 'Google Gemini'
    if (vl.startsWith('glm')) return '智谱 GLM'
    if (vl.startsWith('moonshot') || vl.includes('kimi')) return 'Moonshot Kimi'
    if (vl.includes('doubao')) return '字节豆包'
    return '自定义 / 其他'
  }

export {
  MGR,
  GLOBAL_MGR,
  MGR_ERR,
  MGR_LOADING,
  MODELS,
  MODELS_ERR,
  MODELS_LOADING,
  loadGlobalMgrData,
  loadMgrData,
  ensureProjectCatalog,
  loadModelsData,
  loadProjectPlugins,
  modelProviderOf,
  projCatalogOf,
}
