// 侧边浏览器宿主：把 GUI 形态的浏览器挂到 #side-browser（#chat-area 右列），并注册 inline 卡。
//   · GUI 形态组件由 SubPj5 包构建为 /browser/floria-side-browser.iife.js（window.FloriaSideBrowser，
//     先于 /app.js 载入），结构/配色对照 SubPj6-FloriaGUI；
//   · 挂载 #side-browser；
//   · 注册 inline 卡 instanceId=floria-side-browser：open/load/page 等命令经 cardBus 暴露给 @ 提及派发器；
//   · Config/tabs.json 的内部页声明由组件自读，宿主只给 configUrl；
//   · 顶栏 #browser-btn 开合浏览器。
import { cardBus } from '../engine/card-bus.js'
import { apiUrl } from '../engine/gateway.js'
import { live, state } from '../engine/state.js'
import { findSession } from '../engine/sessions.js'
import { isGlobalLabel } from '../engine/ext-runtime.js'
import { activeWorkLabel, toast } from '../../core/util.js'
import { composerAppendText, composerFocus } from '../../inputbar/composer-cm.js'
/* @module feature/side-browser/side-browser-host.js */

  // 引擎卡调用：POST /gateway/card-call（label=@engine）→ SubPj6 托管的 moli 驱动库。
  // 契约见 SubPj5 20261220212507-无头引擎选型与方案/方案.md 第 3 节；回执统一 {ok:true,result}|{ok:false,error:{code,message}}。
  const ENGINE_CARD_LABEL = '@engine'
  function normalizeEngineReply(status, data) {
    if (status === 200 && data && data.ok === true) return { ok: true, result: data.result }
    if (status === 200 && data && data.ok === false) {
      const e = data.error
      if (e && typeof e === 'object') return { ok: false, error: { code: String(e.code || 'E_INTERNAL'), message: String(e.message || '引擎错误') } }
      const text = String(e || '引擎错误')
      const codeHit = /E_[A-Z_]+/.exec(text)
      return { ok: false, error: { code: codeHit ? codeHit[0] : 'E_INTERNAL', message: text } }
    }
    if (status === 409) return { ok: false, error: { code: 'E_ENGINE_DOWN', message: '引擎卡不在场' } }
    if (status === 503) return { ok: false, error: { code: 'E_ENGINE_DOWN', message: '无在线持卡浏览器' } }
    if (status === 504) return { ok: false, error: { code: 'E_TIMEOUT', message: '引擎命令超时' } }
    return { ok: false, error: { code: 'E_INTERNAL', message: String((data && (data.error || data.message)) || ('HTTP ' + status)) } }
  }
  function engineCardCall(cmd, args) {
    const timeoutMs = cmd === 'page.frame' || cmd === 'page.state' ? 4000 : 15000
    return fetch(apiUrl('/gateway/card-call'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd, label: ENGINE_CARD_LABEL, args: args || {}, timeoutMs }),
    })
      .then((res) => res.json().catch(() => null).then((data) => normalizeEngineReply(res.status, data)))
      .catch((err) => ({ ok: false, error: { code: 'E_ENGINE_DOWN', message: String((err && err.message) || err) } }))
  }

  // 起始页磁贴 = 本项目每个 preview 卡各一项（名称取 card.json title，URL 各自独立），
  // 有传统单页预览时再补一项「<项目 label> 主页」。卡表来自网关 /gateway/preview-cards；
  // 卡声明 backend（或项目级 backend）时走同源代理 /backend/<label>/…，否则走静态 /preview/…。
  const TILE_COLORS = ['#7c5cff', '#4d6bfe', '#10a37f', '#e8890c', '#e0567a', '#0ea5e9']
  const PREVIEW_LINKS_TTL = 15000
  const previewLinksCache = new Map() // label -> { at, links }

  function cardEntryPath(entry) {
    return String(entry).split('/').map((seg) => encodeURIComponent(seg)).join('/')
  }

  // 项目级后端探测：命中返回后端显示名（同时拉起/复用进程并种下 /backend 代理票），否则空串。
  function detectProjectBackend(label) {
    return fetch(apiUrl(`/gateway/backend?label=${encodeURIComponent(label)}`))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => (d && d.url ? String(d.name || '') : ''))
      .catch(() => '')
  }

  function fetchPreviewLinks(label) {
    return fetch(apiUrl(`/gateway/preview-cards?label=${encodeURIComponent(label)}`))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const cards = Array.isArray(d && d.previewCards) ? d.previewCards : []
        const hasIndex = !!(d && d.hasIndex && d.indexEnabled !== false)
        // 项目级 backend（Pj15 类纯服务器项目可能无 index.html）：命中即给「<项目名>」入口，
        // 否则有静态单页时给 index.html。新网关在 preview-cards 里直接下发 hasBackend，
        // 旧网关才回退 /gateway/backend 探测（免多余拉起/竞态）。
        const backendReady = d && typeof d.hasBackend === 'boolean'
          ? Promise.resolve(d.hasBackend ? String(d.backendName || '') || label : '')
          : detectProjectBackend(label)
        return backendReady.then((backendName) => {
          // 项目级 backend 存在时，全部卡都归后端卡（卡内 api/* 只有 /backend/ 代理链能提供，
          // 静态 /preview/ 会 404）；卡级 backend 声明仍独立生效。
          const links = []
          for (let i = 0; i < cards.length; i++) {
            const c = cards[i]
            if (!c || c.enabled === false || typeof c.id !== 'string' || !c.id) continue
            const title = typeof c.title === 'string' && c.title ? c.title : c.id
            const entry = typeof c.entry === 'string' && c.entry ? c.entry : 'index.html'
            const useBackend = c.backend === true || !!backendName
            const base = useBackend
              ? '/backend/' + encodeURIComponent(label) + '/' + encodeURIComponent(c.id) + '/'
              : '/preview/' + encodeURIComponent(label) + '/' + encodeURIComponent(c.id) + '/'
            links.push({
              name: title,
              url: base + cardEntryPath(entry),
              mark: title.slice(0, 1).toUpperCase(),
              color: TILE_COLORS[i % TILE_COLORS.length],
              // 每个项目都有自己的网址：后端卡取后端名（回退标题），静态卡用项目 label。
              localName: useBackend ? String(c.backendName || backendName || title) : label,
            })
          }
          // 项目已有预览卡时不再追加项目级 backend 入口（卡本身可直达后端，避免重复磁贴）；
          // 无卡的项目（纯后端）才补一个「<项目 label>」入口。
          if (backendName && !links.length) {
            links.push({
              name: label,
              url: '/backend/' + encodeURIComponent(label) + '/',
              mark: 'P',
              color: TILE_COLORS[0],
              localName: backendName,
            })
          } else if (!backendName && hasIndex) {
            links.push({
              name: label,
              url: '/preview/' + encodeURIComponent(label) + '/index.html',
              mark: 'P',
              color: TILE_COLORS[0],
              localName: label,
            })
          }
          previewLinksCache.set(label, { at: Date.now(), links })
          return links
        })
      })
      .catch(() => {
        // 网关请求失败不落缓存，下次打开重试。
        return []
      })
  }

  // 摘要「网页」组数据源：当前项目预览页（同起始页磁贴口径，命中 15s 缓存）。
  function projectPreviewLinks(label) {
    if (!label || isGlobalLabel(label)) return Promise.resolve([])
    const hit = previewLinksCache.get(label)
    if (hit && Date.now() - hit.at < PREVIEW_LINKS_TTL) return Promise.resolve(hit.links)
    return fetchPreviewLinks(label)
  }

  // 起始页搜索面板数据源：全部有预览的项目链接（各项目磁贴同口径，附 project 名）。
  let allLinksCache = null // { at, links }
  function allProjectLinks() {
    if (allLinksCache && Date.now() - allLinksCache.at < PREVIEW_LINKS_TTL) return Promise.resolve(allLinksCache.links)
    return fetch(apiUrl('/gateway/sessions'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const groups = Array.isArray(d && d.groups) ? d.groups : []
        const labels = groups
          .filter((g) => g && g.hasPreview && typeof g.label === 'string' && g.label && !isGlobalLabel(g.label))
          .map((g) => g.label)
        return Promise.all(labels.map((label) =>
          projectPreviewLinks(label).then((links) =>
            (Array.isArray(links) ? links : []).map((l) => ({ ...l, project: label }))),
        )).then((parts) => {
          const out = []
          for (const part of parts) for (const l of part) out.push(l)
          allLinksCache = { at: Date.now(), links: out }
          return out
        })
      })
      .catch(() => [])
  }

  // 侧栏浏览器启动钩子：进入 /backend/<label>/… 前先让网关执行该卡启动脚本并等就绪；
  // 成功后 fetch 已带回 floria_bp2 代理票，随后 iframe 同源导航直接放行（不在 URL 放 token）。
  async function launchSideBrowserTarget(info) {
    const raw = String((info && info.url) || '')
    if (!raw) return { ok: true }
    let u
    try {
      u = new URL(raw, location.href)
    } catch {
      return { ok: false, error: '无效的启动地址' }
    }
    if (u.origin !== location.origin || !u.pathname.startsWith('/backend/')) return { ok: true }
    let label = ''
    try {
      label = decodeURIComponent(u.pathname.slice('/backend/'.length).split('/').filter(Boolean)[0] || '')
    } catch {
      label = ''
    }
    if (!label) return { ok: false, error: '缺少项目 label' }
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 25000)
    try {
      const res = await fetch(apiUrl('/gateway/preview/launch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label, url: u.pathname + u.search }),
        signal: ctl.signal,
      })
      const d = await res.json().catch(() => null)
      if (!res.ok || !d || d.ok === false) {
        return { ok: false, error: (d && d.error) || '启动失败（HTTP ' + res.status + '）' }
      }
      return { ok: true, name: d.name || '', localName: (info && info.localName) || '' }
    } catch (e) {
      if (e && e.name === 'AbortError') return { ok: false, error: '启动超时，请重试' }
      return { ok: false, error: '启动请求失败：' + String((e && e.message) || e) }
    } finally {
      clearTimeout(timer)
    }
  }

  const FILES_LINK = { name: '文件', page: 'files', path: '', mark: 'F', color: '#6b7280' }

  function homeLinks() {
    const links = [FILES_LINK]
    // 终端标签页（2026-12-16）：当前会话在线 CLI 进程的交互终端；命令不写转录、不进消息流。
    const sid = state.currentHash || ''
    if (sid) {
      const curLabel = activeWorkLabel()
      links.push({
        name: '终端',
        page: 'terminal',
        session: sid,
        label: curLabel && !isGlobalLabel(curLabel) ? curLabel : '',
        mark: '>_',
        color: '#334155',
      })
    }
    // 起始页磁贴跟随项目选择器；项目选择器为「全局（默认）」时回退到当前会话所属项目。
    // 仅当会话本身也属全局（sessionProject 为空）时只留「文件」「终端」。
    const label = activeWorkLabel()
    if (!label || isGlobalLabel(label)) return links
    const hit = previewLinksCache.get(label)
    if (hit && Date.now() - hit.at < PREVIEW_LINKS_TTL) return links.concat(hit.links)
    return fetchPreviewLinks(label).then((list) => links.concat(list))
  }

  const SIDE_BROWSER_INSTANCE = 'floria-side-browser'
  let sideBrowserCtl = null

  // 侧栏预览帧登记表（frame → {label, scope}）：卡→卡切换消息的来源门禁。
  const sideBrowserFrames = new Map()
  // 待投递的卡初始化：目标帧 mount 后挂 load 监听，文档就绪再发 floria-wk-card-init。
  let pendingCardInit = null

  function sideBrowserFrameBySource(src) {
    if (!src) return null
    for (const [frame, info] of sideBrowserFrames) {
      if (frame.contentWindow === src) return { ...info, frame }
    }
    return null
  }

  // 预览帧桥（rail-ext / quote 等）：侧栏浏览器当前活动帧与帧归属 label（旧 .preview-frame 链的迁移口）。
  function activeSideBrowserFrame() {
    try {
      return sideBrowserCtl && typeof sideBrowserCtl.activeFrame === 'function' ? sideBrowserCtl.activeFrame() : null
    } catch {
      return null
    }
  }
  function sideBrowserFrameLabel(frame) {
    const info = frame ? sideBrowserFrames.get(frame) : null
    return info ? info.label || '' : ''
  }

  // 解析同 label 目标卡的入口 URL：与起始页磁贴同一归一规则（项目级 backend 优先）。
  async function resolveCardNav(label, card) {
    try {
      const r = await fetch(apiUrl(`/gateway/preview-cards?label=${encodeURIComponent(label)}`))
      const d = r.ok ? await r.json() : null
      const cards = Array.isArray(d && d.previewCards) ? d.previewCards : []
      const hit = cards.find((c) => c && c.id === card && c.enabled !== false)
      if (!hit) return null
      const backendName = d && typeof d.hasBackend === 'boolean'
        ? (d.hasBackend ? String(d.backendName || '') : '')
        : await detectProjectBackend(label)
      const useBackend = hit.backend === true || !!backendName
      const entry = typeof hit.entry === 'string' && hit.entry ? hit.entry : 'index.html'
      const title = typeof hit.title === 'string' && hit.title ? hit.title : card
      const base = useBackend
        ? '/backend/' + encodeURIComponent(label) + '/' + encodeURIComponent(card) + '/'
        : '/preview/' + encodeURIComponent(label) + '/' + encodeURIComponent(card) + '/'
      return {
        url: base + cardEntryPath(entry),
        localName: useBackend ? String(hit.backendName || backendName || title) : label,
      }
    } catch {
      return null
    }
  }

  // 卡→卡切换（如 PDF 卡编译失败 → 编译日志卡）：只认已注册预览帧的来源，按当前浏览器标签导航，
  // 目标帧 load 后投 floria-wk-card-init。卡 id 走白名单校验，payload 原样转交。
  function handleCardSwitch(e) {
    const d = e.data
    if (!d || typeof d !== 'object' || d.type !== 'floria-wk-card-switch') return
    const src = sideBrowserFrameBySource(e.source)
    if (!src || !src.label) return
    const card = typeof d.card === 'string' ? d.card.trim() : ''
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(card)) return
    resolveCardNav(src.label, card).then((nav) => {
      if (!nav || !sideBrowserCtl) return
      if (pendingCardInit) clearTimeout(pendingCardInit.timer)
      const payload = d.payload && typeof d.payload === 'object' ? d.payload : null
      pendingCardInit = {
        label: src.label, url: new URL(nav.url, location.href).href, card, payload,
        timer: setTimeout(() => { pendingCardInit = null }, 8000),
      }
      // 新开标签页打开目标卡并激活（保留原 PDF 标签）；当前仍是空白起始页时组件会就地复用该标签。
      sideBrowserCtl.dispatch('open', { url: nav.url, localName: nav.localName })
    })
  }

  function sideBrowserBox() {
    return document.getElementById('side-browser')
  }

  function syncBrowserButton() {
    const btn = document.getElementById('browser-btn')
    if (!btn || !sideBrowserCtl) return
    const on = sideBrowserCtl.isOpen()
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-pressed', String(on))
    btn.title = on ? '收起侧边浏览器' : '侧边浏览器'
  }

  // 可见性全局化：不再按项目/语境隐藏侧栏浏览器——展开状态只由用户开合决定，
  // 切换项目、新建会话、空态、编辑卡、插件页与管理卡均保持展开。
  function syncSideBrowserScope() {
    if (!sideBrowserCtl) return
    sideBrowserCtl.setSuppressed(false)
  }

  // 项目切换后重渲起始页磁贴（缓存按 label 分键，refreshHome 只清签名重取）。
  function refreshSideBrowserHome() {
    allLinksCache = null
    try { if (sideBrowserCtl) sideBrowserCtl.refreshHome() } catch { /* 未挂载时忽略 */ }
  }

  function initSideBrowser() {
    const box = sideBrowserBox()
    if (!box || sideBrowserCtl) return
    const sideBrowserApi = window.FloriaSideBrowser
    if (!sideBrowserApi || typeof sideBrowserApi.mount !== 'function') {
      throw new Error('侧边浏览器组件未加载：window.FloriaSideBrowser 缺失（检查 /browser/floria-side-browser.iife.js 是否先于 /app.js 载入）')
    }
    sideBrowserCtl = sideBrowserApi.mount(box, {
      ns: SIDE_BROWSER_INSTANCE,
      appOrigin: location.origin,
      configUrl: '/browser/Config/tabs.json',
      getHomeLinks: homeLinks,
      getStartLinks: allProjectLinks,
      launchTarget: launchSideBrowserTarget,
      engineCall: engineCardCall,
      onElementRequest: ({ mode, instruction, url, tag, selector, label, text }) => {
        const lines = [
          mode === 'modify' ? '请修改所选网页元素。' : '请解释所选网页元素。',
          '页面：' + (url || '未知'),
          '元素：' + tag + (label ? ' · ' + label : ''),
          '选择器：' + selector,
        ]
        if (text) lines.push('可见文字：' + text)
        lines.push('要求：' + instruction)
        composerAppendText('\n' + lines.join('\n') + '\n')
        composerFocus()
      },
      onChange: syncBrowserButton,
      // 自动注册：组件为 /preview/<label>/、/backend/<label>/ web 帧上报 mount/unmount/active，
      // 这里把帧挂进卡片总线——预览卡（floria-pv）的 broadcast 与 src-open 才能经同一总线到达。
      onFrameMount: (frame, info) => {
        if (!frame || !info || !info.label) return
        sideBrowserFrames.set(frame, { label: info.label, scope: info.scope })
        const kind = info.scope === 'backend' ? 'backend' : 'preview'
        const key = cardBus.registerFrame({ kind, label: info.label, el: frame })
        if (key) cardBus.setFrameActive(key, frame.__sbActive !== false)
        const p = pendingCardInit
        if (p && p.label === info.label && p.url === info.url) {
          clearTimeout(p.timer)
          pendingCardInit = null
          frame.addEventListener('load', () => {
            try { frame.contentWindow.postMessage({ type: 'floria-wk-card-init', card: p.card, payload: p.payload }, '*') } catch { /* 帧已离场 */ }
          }, { once: true })
        }
      },
      onFrameUnmount: (frame) => {
        sideBrowserFrames.delete(frame)
        if (frame && frame.__cardKey) cardBus.unregisterFrame(frame.__cardKey)
      },
      onFrameActive: (frame, on) => {
        if (frame && frame.__cardKey) cardBus.setFrameActive(frame.__cardKey, on)
      },
    })
    const invoke = (cmd) => (args) => sideBrowserCtl.dispatch(cmd, args).then((r) => {
      if (r && r.ok === false) throw new Error(r.error || '命令失败')
      return r
    })
    cardBus.registerInlineCard({
      instanceId: SIDE_BROWSER_INSTANCE,
      ns: SIDE_BROWSER_INSTANCE,
      cmds: ['open', 'load', 'page', 'back', 'forward', 'reload', 'close', 'state', 'locate', 'engine'],
      handlers: {
        open: invoke('open'),
        engine: invoke('engineOpen'),
        load: invoke('load'),
        page: invoke('page'),
        back: invoke('back'),
        forward: invoke('forward'),
        reload: invoke('reload'),
        close: invoke('close'),
        // state 附带 cardFrames = 总线里本浏览器注册的 preview/backend 帧（label/ready/cmds），
        // 供 CardCall 观测「自动注册是否生效」。
        state: () => {
          const s = sideBrowserCtl.state()
          s.cardFrames = cardBus.listCaps().filter((c) => c.kind === 'preview' || c.kind === 'backend')
          return s
        },
        locate: () => sideBrowserCtl.locate(),
      },
    })
    window.addEventListener('message', handleCardSwitch)
    const btn = document.getElementById('browser-btn')
    if (btn) {
      btn.innerHTML = sideBrowserApi.PANEL_LEFT
      btn.addEventListener('click', () => {
        sideBrowserCtl.toggle()
        syncBrowserButton()
      })
    }
    syncBrowserButton()
  }

// 外链统一落点：侧边浏览器新标签打开（md 链接、README 链接、编辑卡外链共用）。
function openUrlInSideBrowser(url) {
  const href = String(url || '').trim()
  if (!href) return Promise.resolve(null)
  return cardBus.callCard({ instanceId: SIDE_BROWSER_INSTANCE }, 'open', { url: href }, { timeoutMs: 15000 }).then((ack) => {
    if (ack && ack.ok === false) throw new Error(ack.error || '打开失败')
    return ack ? ack.result : null
  }).catch((e) => {
    toast((e && e.message) || String(e))
    return null
  })
}

// 应用内全部 http(s) 链接 → 侧边浏览器（不占系统浏览器新标签）。跳过侧栏浏览器自身、
// 带 download 的链接、修饰键点击与拖选文本的收尾点击（与 chip 跳转同一守卫）。
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const a = e.target && e.target.closest ? e.target.closest('a[href]') : null
  if (!a || a.closest('#side-browser') || a.hasAttribute('download')) return
  const href = String(a.getAttribute('href') || '').trim()
  if (!/^https?:\/\//i.test(href)) return
  const sel = window.getSelection()
  if (sel && !sel.isCollapsed && String(sel).trim()) return
  e.preventDefault()
  openUrlInSideBrowser(href)
})

export {
  activeSideBrowserFrame,
  allProjectLinks,
  initSideBrowser,
  openUrlInSideBrowser,
  projectPreviewLinks,
  refreshSideBrowserHome,
  sideBrowserFrameBySource,
  sideBrowserFrameLabel,
  syncSideBrowserScope,
}
