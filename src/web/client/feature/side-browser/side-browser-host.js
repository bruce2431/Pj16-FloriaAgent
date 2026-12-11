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
/* @module feature/side-browser/side-browser-host.js */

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
        const links = []
        const cards = Array.isArray(d && d.previewCards) ? d.previewCards : []
        for (let i = 0; i < cards.length; i++) {
          const c = cards[i]
          if (!c || c.enabled === false || typeof c.id !== 'string' || !c.id) continue
          const title = typeof c.title === 'string' && c.title ? c.title : c.id
          const entry = typeof c.entry === 'string' && c.entry ? c.entry : 'index.html'
          const base = c.backend === true
            ? '/backend/' + encodeURIComponent(label) + '/' + encodeURIComponent(c.id) + '/'
            : '/preview/' + encodeURIComponent(label) + '/' + encodeURIComponent(c.id) + '/'
          links.push({
            name: title,
            url: base + cardEntryPath(entry),
            mark: title.slice(0, 1).toUpperCase(),
            color: TILE_COLORS[i % TILE_COLORS.length],
            // 每个项目都有自己的网址：后端卡取后端名（回退标题），静态卡用项目 label。
            localName: c.backend === true ? String(c.backendName || title) : label,
          })
        }
        const hasIndex = !!(d && d.hasIndex && d.indexEnabled !== false)
        // 项目级 backend（Pj15 类纯服务器项目可能无 index.html）：命中即给「<项目名>」入口，
        // 否则有静态单页时给 index.html。探测在项目无后端时只是快速 404。
        return detectProjectBackend(label).then((backendName) => {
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

  const FILES_LINK = { name: '文件', page: 'files', path: '', mark: 'F', color: '#6b7280' }

  function homeLinks() {
    const links = [FILES_LINK]
    // 起始页磁贴跟随项目选择器；项目选择器为「全局（默认）」时回退到当前会话所属项目。
    // 仅当会话本身也属全局（sessionProject 为空）时才只留「文件」。
    const label = state.workProj || state.sessionProject || ''
    if (!label || isGlobalLabel(label)) return links
    const hit = previewLinksCache.get(label)
    if (hit && Date.now() - hit.at < PREVIEW_LINKS_TTL) return links.concat(hit.links)
    return fetchPreviewLinks(label).then((list) => links.concat(list))
  }

  const SIDE_BROWSER_INSTANCE = 'floria-side-browser'
  let sideBrowserCtl = null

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

  // 侧栏浏览器与插件/管理页互斥：只在会话卡或编辑卡在场时显示；全局空态、插件页、管理卡、项目预览
  // 一律 suppress（保留 open 状态，回到会话/编辑卡自动恢复）。
  function syncSideBrowserScope(opts) {
    if (!sideBrowserCtl) return
    const shown = state.wkMainTab === 'file' && !!state.workFile
      ? 'file'
      : state.wkMainTab === 'plugins' ? 'plugins' : 'chat'
    // #preview 路由本身就是「在侧栏浏览器打开项目预览」，强制放行。
    const force = !!(opts && opts.forceShow)
    const allow = force || (!state.mgr && !state.preview && shown !== 'plugins' &&
      (shown === 'file' || !!state.currentHash))
    sideBrowserCtl.setSuppressed(!allow)
  }

  // 项目切换后重渲起始页磁贴（缓存按 label 分键，refreshHome 只清签名重取）。
  function refreshSideBrowserHome() {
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
      onChange: syncBrowserButton,
    })
    const invoke = (cmd) => (args) => sideBrowserCtl.dispatch(cmd, args).then((r) => {
      if (r && r.ok === false) throw new Error(r.error || '命令失败')
      return r
    })
    cardBus.registerInlineCard({
      instanceId: SIDE_BROWSER_INSTANCE,
      ns: SIDE_BROWSER_INSTANCE,
      cmds: ['open', 'load', 'page', 'back', 'forward', 'reload', 'close', 'state', 'locate'],
      handlers: {
        open: invoke('open'),
        load: invoke('load'),
        page: invoke('page'),
        back: invoke('back'),
        forward: invoke('forward'),
        reload: invoke('reload'),
        close: invoke('close'),
        state: () => sideBrowserCtl.state(),
        locate: () => sideBrowserCtl.locate(),
      },
    })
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

export {
  initSideBrowser,
  refreshSideBrowserHome,
  syncSideBrowserScope,
}
