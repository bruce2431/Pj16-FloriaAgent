// 模型管理（插件卡「模型」类的数据与详情渲染）
// 2026-12-09 自全局根 models 预览页整页迁入并改为原生：列表走宿主 MgrUI 壳（与插件/技能/应用同构），
// 供应商详情 / 模型详情 / 新增供应商弹窗在此渲染；不再使用 iframe。唯一的写盘对象 = 全局根密钥池
// `.claude/credentials.json`（label = 全局根 · 散装对话），与价目缓存、models.dev 元数据只读。
// 卡片公开 API（agent 经 CardCall 调用）由 cardBus 内联卡承载：state / AddNewAPIKey / SyncVision / refresh / openAdd。

import { MgrUI } from '../../../core/mgr-ui.js'
import { I } from '../../../core/icons.js'
import { esc, toast, glassDialog } from '../../../core/util.js'
import { apiUrl } from '../../../engine/gateway.js'
import { cardBus } from '../../../engine/card-bus.js'
import { brandOf, brandSvg } from '../../../core/model-brand.js'
/* @module views/cards/plugins/models-view.js */
  // IIFE 隔离内部标识符：拼接器把各件拼进同一作用域，本件与兄弟类存在大量同名工具函数。
  const modelsKind = (() => {

  const ROOT_LABEL = '全局根 · 散装对话'
  const CRED_PATH = '.claude/credentials.json'
  const PRICING_PATH = '.claude/cache/model-pricing.json'
  const MODELS_DEV_URL = 'https://models.dev/api.json'

  // ---------- 视图状态 ----------
  let CRED = null
  let CRED_MTIME = 0
  let VIEW = { mode: 'grid' } // grid | detail（供应商）| model（模型）
  let PVIEW = null             // 进入模型详情时暂存的供应商详情态
  let LOADING = false
  let LOAD_ERR = ''
  let LOAD_PROMISE = null
  let BODY = null              // 当前卡体（详情渲染落点）
  let RERENDER = null          // 宿主整卡重渲（返回列表用）
  let GRID_REFRESH = null      // 宿主网格局部重渲（列表数据变化用）

  let catalogSeq = 0
  let modelInfoSeq = 0

  let MODELS_DEV = null
  let MODELS_DEV_ERR = ''
  let MODELS_DEV_FAILED_AT = 0
  let modelsDevPromise = null
  let PRICING = null
  let PRICING_ERR = ''
  let pricingPromise = null
  const CATALOG_CACHE = new Map()    // provider → { models, url, ok, error, at }
  const CATALOG_INFLIGHT = new Map() // provider → Promise
  const META_CACHE = new Map()       // provider\0model → models.dev 模型对象

  const SYM = { CNY: '¥', USD: '$' }
  const MODAL_ZH = { text: '文本', image: '图像', video: '视频', audio: '音频', pdf: 'PDF' }
  const REASON_ZH = { minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }
  const CATALOG_PROVIDER_OF = {
    deepseek: 'deepseek', glm: 'zhipuai', kimi: 'moonshotai', gemini: 'google',
    openai: 'openai', anthropic: 'anthropic', qwen: 'alibaba', doubao: 'volcengine',
    mistral: 'mistral', openrouter: 'openrouter',
  }
  const OFFICIAL_PROVIDER_OF = { deepseek: 'deepseek', glm: 'zhipu' }
  // 供应商展示名 = 公司/品牌名（与 domain/models.ts、侧栏模型选择器同口径）
  const PROVIDER_LABELS = {
    deepseek: 'DeepSeek', anthropic: 'Anthropic', claude: 'Anthropic',
    openai: 'OpenAI', gpt: 'OpenAI', qwen: '阿里巴巴', dashscope: '阿里巴巴',
    gemini: 'Google', glm: '智谱 AI', kimi: 'Moonshot AI', moonshot: 'Moonshot AI',
    openrouter: 'OpenRouter', mistral: 'Mistral AI', doubao: '字节跳动',
  }
  function providerLabel(name) { return PROVIDER_LABELS[String(name || '').toLowerCase()] || name }


  /* ---------- 数据 ---------- */
  function providers() { return CRED && CRED.providers ? CRED.providers : {} }
  function api(p) { return apiUrl(p) }
  function scrollCardTop() {
    const sc = BODY && BODY.closest('.view-scroll')
    if (sc) sc.scrollTo({ top: 0 })
  }
  function renderGridHost() { if (GRID_REFRESH) GRID_REFRESH() }

  function loadModelsDev() {
    if (MODELS_DEV) return Promise.resolve(MODELS_DEV)
    if (Date.now() - MODELS_DEV_FAILED_AT < 60_000) return Promise.reject(new Error(MODELS_DEV_ERR || '元数据源暂不可用'))
    if (!modelsDevPromise) {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 20_000)
      modelsDevPromise = fetch(MODELS_DEV_URL, { signal: ctl.signal })
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() })
        .finally(() => clearTimeout(timer))
        .then((d) => { MODELS_DEV = d; MODELS_DEV_ERR = ''; return d })
        .catch((e) => {
          MODELS_DEV_ERR = e.message || String(e)
          MODELS_DEV_FAILED_AT = Date.now()
          modelsDevPromise = null
          throw e
        })
    }
    return modelsDevPromise
  }
  function loadPricing() {
    if (PRICING) return Promise.resolve(PRICING)
    pricingPromise ||= fetch(api('/gateway/file?label=' + encodeURIComponent(ROOT_LABEL) + '&path=' + encodeURIComponent(PRICING_PATH)))
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
      .then((txt) => { PRICING = JSON.parse(txt); PRICING_ERR = ''; return PRICING })
      .catch((e) => {
        PRICING_ERR = e.message || String(e)
        pricingPromise = null
        throw e
      })
    return pricingPromise
  }
  function prefetchModelInfo() {
    const jobs = []
    if (!MODELS_DEV && Date.now() - MODELS_DEV_FAILED_AT >= 60_000) jobs.push(loadModelsDev().catch(() => {}))
    if (!PRICING) jobs.push(loadPricing().catch(() => {}))
    if (!jobs.length) return
    Promise.all(jobs).then(() => {
      if (VIEW.mode === 'model') renderModelDetail()
      else if (VIEW.mode === 'detail') renderModelGrid(modelSection())
    })
  }

  function fetchCatalogData(name) {
    const running = CATALOG_INFLIGHT.get(name)
    if (running) return running
    const p = (async () => {
      const r = await fetch(api('/gateway/models/catalog?provider=' + encodeURIComponent(name)))
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status))
      return {
        models: Array.isArray(d.models) ? d.models : [],
        url: d.url || '',
        ok: d.ok !== false,
        error: d.ok === false ? (d.error || '供应商未返回模型清单') : '',
      }
    })().finally(() => CATALOG_INFLIGHT.delete(name))
    CATALOG_INFLIGHT.set(name, p)
    return p
  }
  function applyCatalogToView(name, data) {
    const st = providerStateFor(name)
    if (!st) return
    st.catalog = { models: mergeCatalog(data.models || [], st.selected), url: data.url || '' }
    st.error = data.ok ? '' : friendlyError(data.error || '供应商未返回模型清单')
    st.loading = false
    if (VIEW.mode === 'detail') { st.restoreScroll = currentScroll(); renderProviderDetail() }
    else renderModelDetail()
  }
  function prefetchCatalogs(force) {
    for (const name of Object.keys(providers())) {
      const cached = CATALOG_CACHE.get(name)
      if (!force && cached && cached.ok) continue
      fetchCatalogData(name)
        .then((d) => {
          const rec = { ...d, at: Date.now() }
          CATALOG_CACHE.set(name, rec)
          applyCatalogToView(name, rec)
        })
        .catch((e) => {
          const rec = { models: [], url: '', ok: false, error: friendlyError(e.message || e), at: Date.now() }
          CATALOG_CACHE.set(name, rec)
          applyCatalogToView(name, rec)
        })
    }
  }

  async function readCredentials() {
    const r = await fetch(api('/gateway/file?label=' + encodeURIComponent(ROOT_LABEL) + '&path=' + encodeURIComponent(CRED_PATH)))
    if (!r.ok) throw new Error('读取凭据池失败：HTTP ' + r.status)
    const m = /"?([\d.]+)"?/.exec(r.headers.get('ETag') || '')
    CRED_MTIME = m ? Number(m[1]) : 0
    CRED = JSON.parse(await r.text())
  }
  // 首次进入拉取；force = 手动刷新。结果回到网格（宿主局部重渲）。
  function ensureModels(force) {
    if (LOADING) return LOAD_PROMISE || Promise.resolve()
    if (CRED && !force) return Promise.resolve()
    LOADING = true
    LOAD_ERR = ''
    renderGridHost()
    LOAD_PROMISE = (async () => {
      try {
        await readCredentials()
        prefetchModelInfo()
        prefetchCatalogs(!!force)

        VIEW = { mode: 'grid' }
        PVIEW = null
      } catch (e) {
        LOAD_ERR = '加载失败：' + (e && e.message ? e.message : String(e))
      } finally {
        LOADING = false
        LOAD_PROMISE = null
        renderGridHost()
      }
    })()
    return LOAD_PROMISE
  }
  function modelsState() { return { loading: LOADING, error: LOAD_ERR } }

  /* ---------- 供应商列表（宿主网格） ---------- */
  function providerItem(name, cfg) {
    const active = CRED.activeProvider === name
    const count = Array.isArray(cfg.models) ? cfg.models.length : 0
    return {
      key: name,
      name: providerLabel(name),
      desc: [count + ' 个已启用模型', cfg.baseUrl].filter(Boolean).join(' · '),
      icon: brandSvg(brandOf(name, cfg)),
      color: MgrUI.color(name),
      initial: (name[0] || '?').toUpperCase(),
      action: active ? { on: true, title: '默认供应商' } : undefined,
    }
  }
  function modelsItems(q) {
    const query = String(q || '').trim().toLowerCase()
    const ps = providers()
    return Object.keys(ps)
      .filter((n) => !query || n.toLowerCase().includes(query) || providerLabel(n).toLowerCase().includes(query) || String(ps[n].baseUrl || '').toLowerCase().includes(query))
      .map((n) => providerItem(n, ps[n]))
  }

  /* ---------- 供应商详情 ---------- */
  function currentScroll() {
    const sc = BODY && BODY.closest('.view-scroll')
    return sc ? sc.scrollTop : 0
  }
  function restoreScroll(top) {
    const sc = BODY && BODY.closest('.view-scroll')
    if (sc && top) sc.scrollTop = top
  }
  function modelSection() {
    return BODY ? BODY.querySelector('.model-sec') : null
  }
  function renderProviderDetail() {
    const name = VIEW.provider
    const cfg = providers()[name]
    if (!cfg || !BODY) { backToGrid(); return }
    const active = CRED.activeProvider === name
    MgrUI.detail(BODY, {
      typeLabel: '供应商',
      name: providerLabel(name),
      icon: brandSvg(brandOf(name, cfg), true),
      color: MgrUI.color(name),
      initial: (name[0] || '?').toUpperCase(),
      action: active ? { on: true, title: '默认供应商' } : undefined,
      onBack() { backToGrid() },
      onMounted(host) {
        const d = host.querySelector('.mgr-dl-desc')
        if (d) d.remove()
        const sec = host.querySelector('.mgr-dl-sec')
        if (sec) sec.remove()
        mountModelSection(host)
      },
    })
    if (VIEW.restoreScroll) { restoreScroll(VIEW.restoreScroll); VIEW.restoreScroll = 0 }
  }
  function mountModelSection(host) {
    const pane = host.querySelector('.mgr-detail')
    if (!pane) return
    pane.classList.add('models-view')
    const sec = document.createElement('div')
    sec.className = 'model-sec'
    sec.innerHTML =
      '<div class="model-bar">' +
        '<div class="mgr-search">' + I.mag + '<input type="text" data-model-search placeholder="搜索模型…" autocomplete="off" spellcheck="false"></div>' +
        '<span class="mgr-note" data-cat-note hidden></span>' +
        '<button class="mgr-retry" type="button" data-act="save">保存启用项</button>' +
      '</div>' +
      '<div class="mgr-grid" data-mgr-grid></div>'
    pane.appendChild(sec)
    sec.querySelector('[data-model-search]').value = VIEW.q || ''
    syncNote()
    syncSelection()
    renderModelGrid(sec)
  }
  function modelGridOpts() {
    const q = String(VIEW.q || '').trim().toLowerCase()
    const rows = (VIEW.catalog.models || []).filter((m) => !q || m.id.toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q))
    const dates = new Map(rows.map((m) => [m.id, (metaFor(VIEW.provider, m.id) || {}).release_date || '']))
    rows.sort((a, b) => {
      const da = dates.get(a.id)
      const db = dates.get(b.id)
      if (da && db) return db < da ? -1 : db > da ? 1 : 0
      if (da) return -1
      if (db) return 1
      return 0
    })
    return {
      items: rows.map(modelItem),
      empty: q ? '没有匹配的模型' : '暂无模型',
      onItem(key) { openModelDetail(key) },
      onAction(key) { toggleModel(key) },
    }
  }
  function renderModelGrid(host) { MgrUI.grid(host || modelSection() || BODY, modelGridOpts()) }
  function capBadgesHtml(caps) {
    return caps.map((c) => {
      const icon = I[CAP_ICON[c]]
      return icon ? '<span class="cap-ic" title="' + esc(c) + '" aria-label="' + esc(c) + '">' + icon + '</span>' : ''
    }).join('')
  }
  function modelItem(m) {
    const on = VIEW.selected.has(m.id)
    const meta = metaFor(VIEW.provider, m.id)
    const caps = capsOf(meta, m)
    return {
      key: m.id,
      name: (meta && meta.name) || m.name || m.id,
      desc: '',
      badges: capBadgesHtml(caps),
      color: MgrUI.color(m.id),
      initial: (m.id[0] || '?').toUpperCase(),
      action: { on, key: m.id, title: on ? '已启用（点击停用）' : '未启用（点击启用）' },
    }
  }

  /* ---------- 模型详情 ---------- */
  function findMeta(models, lower) {
    if (!models) return null
    for (const [k, m] of Object.entries(models)) {
      if (k.toLowerCase() === lower) return m
      const canon = m && m.canonical_model_id
      if (canon && String(canon).toLowerCase().split('/').pop() === lower) return m
      if (m && String(m.id || '').toLowerCase().split('/').pop() === lower) return m
    }
    return null
  }
  function metaFor(provider, model) {
    const lower = String(model).toLowerCase()
    const key = provider + '\u0000' + lower
    if (META_CACHE.has(key)) return META_CACHE.get(key)
    if (!MODELS_DEV) return null
    const pid = CATALOG_PROVIDER_OF[provider] || provider
    let result = null
    const local = findMeta(MODELS_DEV[pid] && MODELS_DEV[pid].models, lower)
    if (local) result = { ...local, __from: pid }
    else {
      for (const [p, node] of Object.entries(MODELS_DEV)) {
        if (p === pid) continue
        const hit = findMeta(node && node.models, lower)
        if (hit) { result = { ...hit, __from: p }; break }
      }
    }
    META_CACHE.set(key, result)
    return result
  }
  function visionFromMeta(provider, model) {
    const meta = metaFor(provider, model)
    if (!meta || !meta.modalities || !Array.isArray(meta.modalities.input)) return undefined
    return meta.modalities.input.includes('image')
  }
  function applyVisionFromMeta(cfg, provider, models) {
    if (!cfg || !Array.isArray(models) || !models.length) return 0
    let changed = 0
    cfg.modelVision = cfg.modelVision && typeof cfg.modelVision === 'object' ? cfg.modelVision : {}
    for (const id of models) {
      const v = visionFromMeta(provider, id)
      if (v === true) { if (cfg.modelVision[id] !== true) { cfg.modelVision[id] = true; changed++ } }
      else if (v === false && Object.prototype.hasOwnProperty.call(cfg.modelVision, id)) { delete cfg.modelVision[id]; changed++ }
    }
    return changed
  }
  async function ensureModelMeta() {
    if (!MODELS_DEV) await loadModelsDev().catch(() => {})
    return !!MODELS_DEV
  }

  function priceFor(provider, model, meta) {
    const name = String(model).toLowerCase()
    const offId = OFFICIAL_PROVIDER_OF[provider]
    const off = offId && PRICING && PRICING.official && PRICING.official[offId]
    const offEntry = off && off.models && off.models[name]
    if (offEntry && Array.isArray(offEntry.tiers) && offEntry.tiers.length) {
      return { source: offEntry.source || off.source, tiers: offEntry.tiers, currency: offEntry.tiers[0].currency || 'CNY' }
    }
    const catId = CATALOG_PROVIDER_OF[provider]
    const cat = catId && PRICING && PRICING.catalog && PRICING.catalog[catId]
    const catEntry = cat && cat.models && cat.models[name]
    if (catEntry && Array.isArray(catEntry.tiers) && catEntry.tiers.length) {
      return { source: catEntry.source || cat.source, tiers: catEntry.tiers, currency: catEntry.tiers[0].currency || 'USD' }
    }
    const cost = meta && meta.cost
    if (cost && (typeof cost.input === 'number' || typeof cost.output === 'number')) {
      return {
        source: 'models.dev/' + (meta.__from || catId || provider),
        currency: 'USD',
        tiers: [{
          money: {
            input: cost.input || 0,
            output: cost.output || 0,
            cacheRead: cost.cache_read || 0,
            cacheWrite: typeof cost.cache_write === 'number' ? cost.cache_write : (cost.input || 0),
          },
          currency: 'USD',
        }],
      }
    }
    return null
  }
  function currentPeriod() {
    const bj = new Date(Date.now() + 8 * 3600_000)
    const day = bj.getUTCDay()
    if (day === 0 || day === 6) return 'offPeak'
    const h = bj.getUTCHours()
    return (h >= 9 && h < 12) || (h >= 14 && h < 18) ? 'peak' : 'offPeak'
  }
  function fmtNum(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—'
    return String(Math.round(n * 10000) / 10000)
  }
  function fmtTokens(n) {
    const v = Number(n)
    if (!isFinite(v) || v <= 0) return '—'
    const s = v.toLocaleString('zh-CN')
    return v >= 1_000_000 ? s + '（约 ' + (Math.round(v / 100_000) / 10) + 'M）' : s
  }
  function bandLabel(t) {
    const b = []
    if (t.inputMinK != null || t.inputMaxK != null) {
      b.push('输入 ' + (t.inputMinK != null ? t.inputMinK : 0) + 'K–' + (t.inputMaxK != null ? t.inputMaxK + 'K' : '不限'))
    }
    if (t.outputMinK != null || t.outputMaxK != null) {
      b.push('输出 ' + (t.outputMinK != null ? t.outputMinK : 0) + 'K–' + (t.outputMaxK != null ? t.outputMaxK + 'K' : '不限'))
    }
    return b.join(' · ')
  }
  function priceCardsHtml(tier) {
    const sym = SYM[tier.currency] || ''
    const rate = PRICING && typeof PRICING.rate === 'number' ? PRICING.rate : null
    const cells = [['输入', tier.money.input], ['输出', tier.money.output], ['缓存读', tier.money.cacheRead], ['缓存写', tier.money.cacheWrite]]
    return '<div class="price-grid">' + cells.map(([k, v]) =>
      '<div class="price-card"><div class="price-k">' + esc(k) + '</div>' +
      '<div class="price-v">' + esc(sym + fmtNum(v)) + '<span class="price-u">/ 百万 tokens</span></div>' +
      (tier.currency === 'USD' && rate && typeof v === 'number'
        ? '<span class="price-alt">≈ ¥' + esc(fmtNum(v * rate)) + '</span>' : '') +
      '</div>').join('') + '</div>'
  }
  function priceSectionHtml(provider, model, meta, loading) {
    const price = priceFor(provider, model, meta)
    let body = ''
    if (!price) {
      let msg
      if (loading) msg = '正在加载价目…'
      else {
        const out = (meta && meta.modalities && meta.modalities.output) || []
        if (out.some((m) => m === 'image' || m === 'video' || m === 'audio')) {
          msg = '该模型按生成内容计费（图片/视频/音频），不是 token 单价；models.dev 与厂商价目均未收录金额。'
        } else if (PRICING_ERR) {
          msg = '价目缓存不可读（' + esc(PRICING_ERR) + '），models.dev 也未收录该模型单价。'
        } else {
          msg = '厂商价目与 models.dev 目录均未收录该模型单价。'
        }
      }
      body = '<div class="minfo-note' + (loading ? '' : ' warn') + '">' + msg + '</div>'
    } else {
      const multi = price.tiers.length > 1
      const cur = currentPeriod()
      body = price.tiers.map((t) => {
        const label = t.period ? (t.period === 'peak' ? '高峰时段' : '空闲时段') : bandLabel(t)
        const now = t.period && t.period === cur ? '<span class="price-now">当前时段</span>' : ''
        return (multi && label ? '<div class="price-tier"><div class="price-tier-h">' + esc(label) + now + '</div>' : '') +
          priceCardsHtml(t) + (multi && label ? '</div>' : '')
      }).join('')
      let note = price.currency === 'CNY' ? '人民币 / 百万 tokens' : ''
      if (price.tiers.some((t) => t.period)) note += (note ? '；' : '') + '高峰 = 工作日 9:00–12:00、14:00–18:00（北京时间）'
      if (note) body += '<div class="price-note">' + note + '</div>'
    }
    return '<section class="minfo-sec"><h3 class="mgr-dl-sech">API 价格<span class="minfo-src">每百万 tokens</span></h3>' + body + '</section>'
  }
  // 能力图标（I 表的 cap* 键 + 悬停文本）
  const CAP_ICON = {
    文本生成: 'capText', 图片生成: 'capImage', 视频生成: 'capVideo', 音频生成: 'capAudio',
    识图: 'capVision', 视频理解: 'capVideoIn', 音频输入: 'capAudioIn', 'PDF 输入': 'capPdf',
    工具调用: 'capTools', 推理: 'capReasoning', 结构化输出: 'capStructured', 附件: 'capAttach', 开源权重: 'capOpenWeights',
  }
  function capsOf(meta, catalogModel) {
    const caps = []
    if (meta) {
      const inp = (meta.modalities && meta.modalities.input) || []
      const out = (meta.modalities && meta.modalities.output) || []
      const outZh = { text: '文本生成', image: '图片生成', video: '视频生成', audio: '音频生成' }
      out.forEach((m) => { if (outZh[m]) caps.push(outZh[m]) })
      if (inp.includes('image')) caps.push('识图')
      if (inp.includes('video')) caps.push('视频理解')
      if (inp.includes('audio')) caps.push('音频输入')
      if (inp.includes('pdf')) caps.push('PDF 输入')
      if (meta.tool_call) caps.push('工具调用')
      if (meta.reasoning) caps.push('推理')
      if (meta.structured_output) caps.push('结构化输出')
      if (meta.attachment) caps.push('附件')
      if (meta.open_weights) caps.push('开源权重')
    } else {
      if (catalogModel && catalogModel.vision) caps.push('识图')
      if (catalogModel && catalogModel.tool) caps.push('工具调用')
    }
    return [...new Set(caps)]
  }
  function capsSectionHtml(meta, catalogModel, loading) {
    const caps = capsOf(meta, catalogModel)
    let src = ''
    if (meta && meta.modalities) {
      const inp = (meta.modalities.input || []).map((m) => MODAL_ZH[m] || m).join(' / ')
      const out = (meta.modalities.output || []).map((m) => MODAL_ZH[m] || m).join(' / ')
      src = '输入 ' + (inp || '—') + ' · 输出 ' + (out || '—')
    }
    let body
    if (caps.length) {
      body = '<div class="chips">' + caps.map((c, i) => {
        const icon = I[CAP_ICON[c]]
        const tip = esc(c)
        return icon
          ? '<span class="chip cap-chip' + (i < 3 ? ' strong' : '') + '" title="' + tip + '" aria-label="' + tip + '">' + icon + '</span>'
          : '<span class="chip' + (i < 3 ? ' strong' : '') + '" title="' + tip + '">' + tip + '</span>'
      }).join('') + '</div>'
    } else if (loading) {
      body = '<div class="minfo-note">正在加载模型能力…</div>'
    } else {
      body = '<div class="minfo-note">能力明细不可用（元数据源未收录该模型）。</div>'
    }
    const warn = !meta && MODELS_DEV_FAILED_AT
      ? '<div class="minfo-note warn">元数据源不可达（' + esc(MODELS_DEV_ERR) + '），仅显示本地清单已知能力。</div>'
      : ''
    return '<section class="minfo-sec"><h3 class="mgr-dl-sech">能力<span class="minfo-src">' + esc(src) + '</span></h3>' + body + warn + '</section>'
  }
  function reasoningLevels(meta) {
    if (!meta) return ''
    const opts = meta.reasoning_options
    if (!Array.isArray(opts) || !opts.length) return meta.reasoning ? '支持思考（档位未公开）' : ''
    const parts = []
    for (const o of opts) {
      if (!o || typeof o !== 'object') continue
      if (o.type === 'toggle') parts.push('可开关')
      else if (o.type === 'effort' && Array.isArray(o.values) && o.values.length) {
        parts.push(o.values.map((v) => REASON_ZH[v] || v).join(' / '))
      } else if (o.type === 'budget' || o.type === 'tokens') parts.push('按 token 预算')
    }
    return parts.join(' · ')
  }
  function infoSectionHtml(meta, provider, model) {
    const rows = [
      ['发布时间', meta && meta.release_date ? meta.release_date : '—'],
      ['更新时间', meta && meta.last_updated ? meta.last_updated : '—'],
    ]
    if (meta && meta.knowledge) rows.push(['知识截止', meta.knowledge])
    if (meta && meta.limit && meta.limit.context) rows.push(['上下文窗口', fmtTokens(meta.limit.context)])
    if (meta && meta.limit && meta.limit.output) rows.push(['最大输出', fmtTokens(meta.limit.output)])
    const levels = reasoningLevels(meta)
    if (levels) rows.push(['思考等级', levels])
    if (meta && meta.family) rows.push(['模型家族', meta.family])
    rows.push(['供应商', provider])
    rows.push(['模型 ID', model])
    return '<section class="minfo-sec"><h3 class="mgr-dl-sech">基本信息</h3><dl class="mgr-dl-kv">' +
      rows.map(([k, v]) => '<div class="mgr-dl-kvrow"><dt>' + esc(k) + '</dt><dd>' + esc(String(v)) + '</dd></div>').join('') +
      '</dl></section>'
  }

  function renderModelDetail() {
    const v = VIEW
    const cfg = providers()[v.provider]
    if (!cfg || !PVIEW || !BODY) { VIEW = { mode: 'grid' }; renderGridHost(); return }
    const meta = metaFor(v.provider, v.model)
    const catalogModel = ((PVIEW.catalog && PVIEW.catalog.models) || []).find((m) => m.id === v.model)
    const on = PVIEW.selected.has(v.model)
    const loading = !MODELS_DEV && !MODELS_DEV_FAILED_AT
    const desc = (meta && meta.description) || ''
    const subParts = [...new Set([meta && meta.family].filter((x) => x && x !== v.model && x !== (meta && meta.name)))]
    const sub = subParts.join(' · ')
    MgrUI.detail(BODY, {
      typeLabel: providerLabel(v.provider),
      name: (meta && meta.name) || (catalogModel && catalogModel.name) || v.model,
      sub,
      icon: brandSvg(brandOf(v.provider, cfg), true),
      color: MgrUI.color(v.provider),
      initial: (v.provider[0] || '?').toUpperCase(),
      action: { on, key: v.model, title: on ? '已启用（点击停用）' : '未启用（点击启用）' },
      desc,
      onBack() { backToProvider() },
      onAction(key) { toggleModel(key) },
      onMounted(host) {
        const def = host.querySelector('.mgr-dl-sec')
        if (def) def.remove()
        if (!desc) { const d = host.querySelector('.mgr-dl-desc'); if (d) d.remove() }
        const pane = host.querySelector('.mgr-detail')
        if (!pane) return
        pane.classList.add('models-view')
        const wrap = document.createElement('div')
        wrap.innerHTML =
          priceSectionHtml(v.provider, v.model, meta, loading) +
          capsSectionHtml(meta, catalogModel, loading) +
          infoSectionHtml(meta, v.provider, v.model)
        pane.appendChild(wrap)
      },
    })
    scrollCardTop()
  }
  function openModelDetail(id) {
    if (VIEW.mode !== 'model') PVIEW = VIEW
    VIEW = { mode: 'model', provider: PVIEW.provider, model: id }
    renderModelDetail()
    loadModelInfo()
  }
  async function loadModelInfo() {
    const seq = ++modelInfoSeq
    const v = VIEW
    const needMeta = !MODELS_DEV && Date.now() - MODELS_DEV_FAILED_AT >= 60_000
    const needPrice = !PRICING
    if (!needMeta && !needPrice) return
    const jobs = []
    if (needMeta) jobs.push(loadModelsDev().catch(() => {}))
    if (needPrice) jobs.push(loadPricing().catch(() => {}))
    await Promise.all(jobs)
    if (seq !== modelInfoSeq || VIEW.mode !== 'model') return
    if (VIEW.provider !== v.provider || VIEW.model !== v.model) return
    renderModelDetail()
  }
  function backToProvider() {
    modelInfoSeq++
    if (!PVIEW) { backToGrid(); return }
    VIEW = PVIEW
    PVIEW = null
    renderProviderDetail()
    scrollCardTop()
  }

  function syncSelection() {
    const save = BODY && BODY.querySelector('[data-act="save"]')
    if (save) save.textContent = '保存启用项（' + VIEW.selected.size + '）'
  }
  function syncNote() {
    const input = BODY && BODY.querySelector('[data-model-search]')
    if (input) input.placeholder = VIEW.loading ? '正在拉取清单…' : '搜索模型…'
    const el = BODY && BODY.querySelector('[data-cat-note]')
    if (!el) return
    if (VIEW.error) {
      el.hidden = false
      el.className = 'mgr-note warn'
      el.textContent = VIEW.error + '，已列出密钥池现有模型。'
      el.title = el.textContent
    } else {
      el.hidden = true
      el.textContent = ''
      el.className = 'mgr-note'
    }
  }
  function toggleModel(id) {
    const sel = VIEW.mode === 'model' ? (PVIEW && PVIEW.selected) : VIEW.selected
    if (!sel) return
    if (sel.has(id)) sel.delete(id); else sel.add(id)
    if (VIEW.mode === 'model') { renderModelDetail(); return }
    renderModelGrid(modelSection())
    syncSelection()
  }

  function friendlyError(msg) {
    const s = String(msg || '')
    if (/certificate|cert\b|tls|ssl|handshake|schannel/i.test(s)) return 'TLS 握手失败，当前代理节点无法连接该端点'
    if (/abort|timeout|fetch failed|connect/i.test(s)) return '供应商端点不可达或超时'
    return s || '未知错误'
  }
  function providerStateFor(name) {
    if (VIEW.mode === 'detail' && VIEW.provider === name) return VIEW
    if (VIEW.mode === 'model' && PVIEW && PVIEW.provider === name) return PVIEW
    return null
  }
  async function loadCatalog(name) {
    const seq = ++catalogSeq
    const start = providerStateFor(name)
    if (start) { start.loading = true; start.error = ''; syncNote() }
    try {
      const d = await fetchCatalogData(name)
      CATALOG_CACHE.set(name, { ...d, at: Date.now() })
      const st = providerStateFor(name)
      if (seq !== catalogSeq || !st) return
      st.catalog = { models: d.models, url: d.url }
      st.error = d.ok ? '' : friendlyError(d.error || '供应商未返回模型清单')
    } catch (e) {
      const st = providerStateFor(name)
      if (seq !== catalogSeq || !st) return
      st.error = friendlyError(e.message || e)
      st.catalog = { models: Array.from(st.selected).map((id) => ({ id, enabled: true })), url: '' }
    } finally {
      const st = providerStateFor(name)
      if (seq === catalogSeq && st) {
        st.loading = false
        st.catalog.models = mergeCatalog(st.catalog.models, st.selected)
        st.restoreScroll = currentScroll()
        if (VIEW.mode === 'detail') renderProviderDetail()
        else renderModelDetail()
      }
    }
  }
  function mergeCatalog(list, selected) {
    const out = []
    const seen = new Set()
    for (const m of list) { if (!m || !m.id || seen.has(m.id)) continue; seen.add(m.id); out.push(m) }
    for (const id of selected) if (!seen.has(id)) { seen.add(id); out.push({ id, enabled: true }) }
    return out
  }

  /* ---------- 进入 / 返回 ---------- */
  function openProvider(name) {
    const cfg = providers()[name]
    if (!cfg) return
    const enabled = Array.isArray(cfg.models) ? cfg.models.map(String) : []
    const selected = new Set(enabled)
    PVIEW = null
    const cached = CATALOG_CACHE.get(name)
    const base = cached && cached.models.length
      ? cached.models
      : enabled.map((id) => ({ id, enabled: true, vision: !!(cfg.modelVision && cfg.modelVision[id] === true) }))
    VIEW = {
      mode: 'detail', provider: name, loading: !cached, error: cached ? cached.error : '', q: '',
      selected,
      catalog: { models: mergeCatalog(base, selected), url: cached ? cached.url : '' },
    }
    if (!cached) loadCatalog(name)
  }
  function backToGrid() {
    catalogSeq++
    modelInfoSeq++
    PVIEW = null
    VIEW = { mode: 'grid' }
    if (RERENDER) RERENDER()
  }

  async function saveProvider() {
    const name = VIEW.provider
    const enabled = (VIEW.catalog.models || []).map((m) => m.id).filter((id) => VIEW.selected.has(id))
    for (const id of VIEW.selected) if (!enabled.includes(id)) enabled.push(id)
    if (!enabled.length) { toast('至少启用一个模型'); return }
    const next = JSON.parse(JSON.stringify(CRED))
    const cfg = next.providers[name]
    cfg.models = enabled
    if (!cfg.activeModel || !enabled.includes(cfg.activeModel)) cfg.activeModel = enabled[0]
    await ensureModelMeta()
    applyVisionFromMeta(cfg, name, enabled)
    const btn = BODY && BODY.querySelector('[data-act="save"]')
    if (btn) { btn.disabled = true; btn.textContent = '保存中…' }
    try {
      const wr = await fetch(api('/gateway/file/write'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
      })
      const d = await wr.json().catch(() => ({}))
      if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请刷新后重试' : (d.error || ('HTTP ' + wr.status)))
      await readCredentials()
      await loadCatalog(name)
    } catch (e) {
      toast('保存失败：' + (e.message || e))
      if (btn) { btn.disabled = false; btn.textContent = '保存启用项（' + VIEW.selected.size + '）' }
    }
  }

  // 事件委托：卡体内常驻
  function bindDelegates() {
    // 由宿主 mount 时调用一次；BODY 重挂后事件仍绑定在卡体（innerHTML 重写不换元素）
    if (!BODY || BODY.__modelsBound) return
    BODY.__modelsBound = true
    BODY.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')
      if (!act) return
      const a = act.dataset.act
      if (a === 'refresh') { ensureModels(true); return }
      if (a === 'addprov') { openAdd(); return }
      if (VIEW.mode !== 'detail') return
      if (a === 'save') { saveProvider(); return }
    })
    BODY.addEventListener('input', (e) => {
      if (!e.target.matches('[data-model-search]')) return
      VIEW.q = e.target.value
      renderModelGrid(modelSection())
    })
  }

  /* ---------- 新增供应商弹窗（液态玻璃壳） ---------- */
  let ADD = null   // { ctrl, body }
  function mv(id) { return ADD ? ADD.body.querySelector('[id="' + id + '"]') : null }
  function openAdd() {
    if (ADD) ADD.ctrl.close('cancel')
    const body = document.createElement('div')
    body.className = 'mv-form'
    body.innerHTML =
      '<div class="mv-field"><label for="mv-name">名称（providers 键名）</label><input id="mv-name" placeholder="例如 openrouter" autocomplete="off" spellcheck="false"></div>' +
      '<div class="mv-field"><label for="mv-url">Base URL</label><input id="mv-url" placeholder="https://api.example.com/anthropic" autocomplete="off" spellcheck="false"></div>' +
      '<div class="mv-two">' +
        '<div class="mv-field"><label for="mv-proto">协议</label><select id="mv-proto">' +
          '<option value="anthropic">anthropic（Anthropic Messages）</option>' +
          '<option value="openai-chat">openai-chat（Chat Completions）</option>' +
        '</select></div>' +
        '<div class="mv-field"><label for="mv-key">API Key</label><input id="mv-key" placeholder="sk-..." autocomplete="off" spellcheck="false"></div>' +
      '</div>' +
      '<div class="mv-field"><label for="mv-models">启用模型（每行一个，或逗号分隔）</label><textarea id="mv-models" placeholder="model-a&#10;model-b"></textarea></div>' +
      '<div class="mv-field"><label for="mv-active">默认模型（可留空 = 第一个）</label><input id="mv-active" placeholder="model-a" autocomplete="off" spellcheck="false"></div>'
    let ctrl = null
    ctrl = glassDialog().open({
      title: '新增供应商',
      body,
      className: 'w-[min(36rem,calc(100vw-2rem))]!',
      bodyClassName: 'mv-form-host min-h-0 overflow-y-auto',
      actions: [
        { label: '取消', variant: 'quiet', value: 'cancel' },
        { label: '新增', variant: 'solid', value: 'new', run: () => submitAdd() },
      ],
      onClose: () => { if (ADD && ADD.ctrl === ctrl) ADD = null },
    })
    ADD = { ctrl, body }
    mv('mv-proto').value = 'anthropic'
    setTimeout(() => { const el = mv('mv-name'); if (el) el.focus() }, 30)
  }
  function closeAdd() {
    if (!ADD) return
    const a = ADD
    ADD = null
    a.ctrl.close('cancel')
  }

  async function submitAdd() {
    const name = (mv('mv-name')?.value || '').trim()
    const baseUrl = (mv('mv-url')?.value || '').trim()
    const protocol = mv('mv-proto')?.value || 'anthropic'
    const key = (mv('mv-key')?.value || '').trim()
    const rawModels = (mv('mv-models')?.value || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
    const models = [...new Set(rawModels)]
    const activeModel = (mv('mv-active')?.value || '').trim() || models[0] || ''
    const fail = (msg) => { toast(msg); return Promise.reject(new Error(msg)) }
    if (!/^[A-Za-z0-9_-]+$/.test(name)) return fail('名称只能用字母、数字、下划线、短横线')
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) return fail('Base URL 需以 http(s):// 开头')
    if (!key) return fail('API Key 不能为空')
    if (!models.length) return fail('至少启用一个模型（可稍后在详情页补充）')
    if (activeModel && !models.includes(activeModel)) return fail('默认模型不在启用列表里')
    if (providers()[name]) return fail('供应商「' + name + '」已存在')
    try {
      await backupCredentials()
      const next = JSON.parse(JSON.stringify(CRED))
      const cfg = {
        baseUrl,
        keys: [{ value: key, exhausted: false }],
        activeKeyIndex: 0,
        models,
        activeModel,
        modelVision: {},
      }
      if (protocol !== 'anthropic') cfg.protocol = protocol
      next.providers[name] = cfg
      const wr = await fetch(api('/gateway/file/write'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
      })
      const d = await wr.json().catch(() => ({}))
      if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请刷新后重试' : (d.error || ('HTTP ' + wr.status)))
      closeAdd()
      await ensureModels(true)
    } catch (e) {
      toast('新增失败：' + (e.message || e))
      throw e
    }
  }

  /* ---------- 写盘辅助与卡片公开 API ---------- */
  async function backupCredentials() {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const dir = '.achrives/backups/.claude'
    const bakName = 'credentials.json-' + stamp + '.bak'
    const cr = await fetch(api('/gateway/file/create'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: dir, name: bakName, kind: 'file' }),
    })
    if (!cr.ok) return false
    await fetch(api('/gateway/file/write'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: dir + '/' + bakName, content: JSON.stringify(CRED, null, 2) }),
    })
    return true
  }
  async function AddNewAPIKey(input) {
    const p = input && typeof input === 'object' ? input : {}
    const name = String(p.provider || p.name || '').trim()
    const key = String(p.key || '').trim()
    const baseUrl = String(p.baseUrl || '').trim()
    const protocol = String(p.protocol || '').trim()
    const raw = Array.isArray(p.models) ? p.models : String(p.models || '').split(/[\n,]+/)
    const models = [...new Set(raw.map((s) => String(s).trim()).filter(Boolean))]
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error('provider 名只能用字母、数字、下划线、短横线')
    if (!key) throw new Error('key 不能为空')
    if (!CRED) await readCredentials()
    const next = JSON.parse(JSON.stringify(CRED))
    let cfg = next.providers[name]
    let added
    if (cfg) {
      cfg.keys = Array.isArray(cfg.keys) ? cfg.keys : []
      if (cfg.keys.some((k) => k && k.value === key)) throw new Error('该 Key 已存在于 ' + name)
      cfg.keys.push({ value: key, exhausted: false })
      if (baseUrl) cfg.baseUrl = baseUrl
      if (protocol) cfg.protocol = protocol
      if (models.length) {
        cfg.models = [...new Set([...(cfg.models || []), ...models])]
        if (!cfg.activeModel) cfg.activeModel = cfg.models[0]
      }
      added = 'key'
    } else {
      if (!/^https?:\/\//i.test(baseUrl)) throw new Error('新供应商需要合法的 baseUrl（http/https）')
      if (!models.length) throw new Error('新供应商至少需要一个模型')
      cfg = { baseUrl, keys: [{ value: key, exhausted: false }], activeKeyIndex: 0, models, activeModel: models[0], modelVision: {} }
      if (protocol) cfg.protocol = protocol
      next.providers[name] = cfg
      added = 'provider'
    }
    await ensureModelMeta()
    applyVisionFromMeta(cfg, name, added === 'provider' ? cfg.models : models)
    await backupCredentials()
    const wr = await fetch(api('/gateway/file/write'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
    })
    const d = await wr.json().catch(() => ({}))
    if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请重试' : (d.error || ('HTTP ' + wr.status)))
    await readCredentials()
    renderGridHost()
    if (VIEW.provider === name) loadCatalog(name).catch(() => {})
    return { provider: name, added, keyCount: cfg.keys.length, models: cfg.models, vision: cfg.models.filter((id) => cfg.modelVision && cfg.modelVision[id] === true) }
  }
  async function SyncVision(input) {
    const only = String((input && (input.provider || input.name)) || '').trim()
    if (only && !/^[A-Za-z0-9_-]+$/.test(only)) throw new Error('provider 名不合法')
    if (!CRED) await readCredentials()
    if (!(await ensureModelMeta())) throw new Error('models.dev 元数据不可用，无法判定识图能力')
    const next = JSON.parse(JSON.stringify(CRED))
    const result = {}
    let total = 0
    for (const [pn, cfg] of Object.entries(next.providers || {})) {
      if (only && pn !== only) continue
      if (!cfg || !Array.isArray(cfg.models)) continue
      const changed = applyVisionFromMeta(cfg, pn, cfg.models.map(String))
      total += changed
      result[pn] = { models: cfg.models.length, changed, vision: cfg.models.filter((id) => cfg.modelVision && cfg.modelVision[id] === true) }
    }
    if (only && !result[only]) throw new Error('provider 不存在：' + only)
    if (!total) return result
    await backupCredentials()
    const wr = await fetch(api('/gateway/file/write'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: ROOT_LABEL, path: CRED_PATH, content: JSON.stringify(next, null, 2), ...(CRED_MTIME ? { baseMtime: CRED_MTIME } : {}) }),
    })
    const d = await wr.json().catch(() => ({}))
    if (!wr.ok) throw new Error(d.error === 'conflict' ? '密钥池已被其它操作修改，请重试' : (d.error || ('HTTP ' + wr.status)))
    await readCredentials()
    renderGridHost()
    if (VIEW.mode === 'detail') renderModelGrid(modelSection())
    return result
  }

  /* ---------- 宿主接缝 ---------- */
  // 宿主在渲染「模型」列表 / 详情时调用：绑定卡体、提供重渲口与当前视图。
  function modelsAttach(body, ctx) {
    BODY = body
    RERENDER = ctx && ctx.rerender ? ctx.rerender : null
    bindDelegates()
  }
  function modelsRenderDetail(body, ctx) {
    if (VIEW.mode === 'grid') return false
    modelsAttach(body, ctx)
    if (VIEW.mode === 'model') renderModelDetail()
    else renderProviderDetail()
    return true
  }
  function modelsCommand(cmd) {
    if (cmd === 'refresh') return ensureModels(true).then(() => ({}))
    if (cmd === 'openAdd') { openAdd(); return Promise.resolve({}) }
    return Promise.reject(new Error('未注册的命令 ' + cmd))
  }

  // 内联卡：保留原 iframe 卡的全部公开命令（agent 可继续程序化增 Key / 同步识图）
  cardBus.registerInlineCard({
    instanceId: 'floria-models',
    ns: 'floria-models',
    cmds: ['state', 'AddNewAPIKey', 'SyncVision', 'refresh', 'openAdd'],
    handlers: {
      state: () => ({ provider: VIEW.provider || null, providers: Object.keys(providers()) }),
      AddNewAPIKey: (a) => AddNewAPIKey(a),
      SyncVision: (a) => SyncVision(a),
      refresh: () => ensureModels(true).then(() => ({})),
      openAdd: () => { openAdd(); return {} },
    },
  })

  // ---------- 插件卡类接口（与 kind-plugins / kind-apps 同构） ----------
  return {
    title: () => '模型',
    searchPlaceholder: () => '搜索供应商…',
    actionsHtml: () => '<button class="mgr-act" data-mgr-model-act="refresh" title="刷新">' + I.refresh + '</button>' +
      '<button class="mgr-act" data-mgr-model-act="openAdd" title="新增供应商">' + I.dshPlus + '</button>',
    bindActions(body) {
      body.querySelectorAll('[data-mgr-model-act]').forEach((b) => {
        b.addEventListener('click', () => {
          Promise.resolve(modelsCommand(b.dataset.mgrModelAct))
            .catch((e) => toast('操作失败：' + ((e && e.message) || e)))
        })
      })
    },
    // 列表：状态来自模块；网格数据 = 供应商
    gridOpts(v, H) {
      if (LOADING) return { loading: '加载凭据池中…' }
      if (LOAD_ERR) return { error: { message: LOAD_ERR }, onRetry: () => ensureModels(true) }
      return {
        items: modelsItems(v.q),
        empty: '没有匹配的供应商',
        onItem: (key) => H.openDetail(key),
      }
    },
    open(key) { openProvider(key) },
    ensure({ body, ctx, grid }) { GRID_REFRESH = grid || null; modelsAttach(body, ctx); ensureModels(false) },
    detail(body, key, H) { return modelsRenderDetail(body, { rerender: H.rerender }) },
    retry: () => ensureModels(true),
    deactivate() { closeAdd() },
  }
  })()

export {
  modelsKind,
}
