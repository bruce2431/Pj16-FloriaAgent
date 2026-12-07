// 侧边浏览器（GUI 形态）：对照 SubPj6-FloriaGUI/src/renderer/js/side-browser 的 dsh 移植版——
// 右列抽屉（默认 460px、左缘拖宽、最小 320px）、chip 式 tab 条（地球 + 标题、分隔槽、+、收起）、
// 地址工具栏（后退/前进/刷新 + 地址框 + 前往 + 系统浏览器打开）。
// 起始页（2026-12-06）= 隐式标签页：浏览器打开时装一张 home tab，内容区是 Edge 式起始页
// （居中搜索栏 + 常用磁贴，默认首项由宿主经 getHomeLinks 给出）；home tab 不在顶栏生成 chip，
// 一旦导航即转为普通标签。同源 /preview/ 地址可由起始页直接内嵌（预览网页）。
// 下面两件事沿用 Floria 既有能力，不在 GUI 版里：
//   · 内部页（/browser/Config/tabs.json）：page{id,payload} 打开/复用「编辑标签页」，ready 后投命令；
//   · inline 卡命令面（open/load/page/back/forward/reload/close/state/locate）由宿主注册。
// 安全口径不变：外部地址只收 http/https、拒凭据/自身 origin/超长；iframe 固定 sandbox。
/* @module feature/side-browser/side-browser.js */
const FloriaSideBrowser = (function () {
  'use strict'

  var MAX_URL_LENGTH = 16 * 1024
  var MAX_HISTORY = 100
  var MIN_WIDTH = 320
  var DEFAULT_NS = 'floria-side-browser'
  var WEB_SANDBOX = 'allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals'
  var INTERNAL_SANDBOX = 'allow-scripts allow-same-origin allow-forms'

  var REASONS = {
    empty: '请输入网址',
    invalid: '网址格式无效',
    protocol: '只支持 http / https 地址',
    credentials: '地址不能包含用户名或密码',
    'application-origin': '不能打开应用自身地址'
  }

  var GLOBE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke-width="1" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M7.99986 14.0887C11.3626 14.0887 14.0886 11.3627 14.0886 7.99998C14.0886 4.63727 11.3626 1.91125 7.99986 1.91125C4.63715 1.91125 1.91113 4.63727 1.91113 7.99998C1.91113 11.3627 4.63715 14.0887 7.99986 14.0887Z" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M2.34619 8H13.6538" stroke="currentColor" stroke-linecap="square"></path><path vector-effect="non-scaling-stroke" d="M7.99976 14.0889C9.23509 14.0889 10.1743 11.3629 10.1743 8.00006C10.1743 4.63739 9.23509 1.91138 7.99976 1.91138" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M7.99973 14.0889C6.76445 14.0889 5.8252 11.3629 5.8252 8.00006C5.8252 4.63739 6.76445 1.91138 7.99973 1.91138" stroke="currentColor"></path></svg>'
  var CLOSE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="1 1 14 14" width="14" height="14" fill="none" stroke-width="1" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M3.5 3.5L12.5 12.5" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M12.5 3.5L3.5 12.5" stroke="currentColor"></path></svg>'
  var PANEL_LEFT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke-width="1" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M5.5 1.5V14.5" stroke="currentColor"></path></svg>'
  // 全屏 / 还原（与 dsh 图标同系列：16 格、1px non-scaling 线）。
  var EXPAND = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke-width="1" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M9.5 2.5H13.5V6.5" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M13.5 2.5L9 7" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M6.5 13.5H2.5V9.5" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M2.5 13.5L7 9" stroke="currentColor"></path></svg>'
  var COLLAPSE_FULL = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke-width="1" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M13.5 6.5H9.5V2.5" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M9.5 6.5L13.5 2.5" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M2.5 9.5H6.5V13.5" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M6.5 9.5L2.5 13.5" stroke="currentColor"></path></svg>'
  var ICONS = {
    back: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.2 5.2 8 10 12.8"/></svg>',
    forward: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.2 10.8 8 6 12.8"/></svg>',
    reload: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.55"/><path d="M13 2.6v3h-3"/></svg>',
    go: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 8h9.2"/><path d="M9.2 4.4 12.8 8l-3.6 3.6"/></svg>',
    external: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 3.4H3.4v9.2h9.2V9.8"/><path d="M9.4 3.4h3.2v3.2"/><path d="M12.6 3.4 7.6 8.4"/></svg>',
    mag: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.6"/><path d="m10.5 10.5 3 3"/></svg>'
  }

  function el(tag, className, attrs) {
    var node = document.createElement(tag)
    if (className) node.className = className
    var map = attrs || {}
    for (var key in map) {
      if (!Object.prototype.hasOwnProperty.call(map, key)) continue
      node.setAttribute(key, map[key])
    }
    return node
  }

  // 起始页搜索：网址原样/补 https，其它词走 Bing（与 SubPj5 app/ 的 smartHref 同规则）。
  function startHref(value) {
    var s = String(value == null ? '' : value).trim()
    if (s === '') return ''
    if (/^https?:\/\//i.test(s)) return s
    if (!/\s/.test(s) && /[\/.]/.test(s)) return s
    return 'https://www.bing.com/search?q=' + encodeURIComponent(s)
  }

  function parseAddress(value, applicationOrigin) {
    var trimmed = String(value == null ? '' : value).trim()
    if (trimmed === '') return { ok: false, reason: 'empty' }
    if (trimmed.length > MAX_URL_LENGTH) return { ok: false, reason: 'invalid' }
    var explicitScheme = /^[A-Za-z][A-Za-z\d+.-]*:(?!\d+(?:[/?#]|$))/u.test(trimmed)
    var candidate = explicitScheme ? trimmed : 'https://' + trimmed
    var url
    try { url = new URL(candidate) } catch (_e) { return { ok: false, reason: 'invalid' } }
    if (url.username !== '' || url.password !== '') return { ok: false, reason: 'credentials' }
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      if (applicationOrigin !== undefined && applicationOrigin !== 'null') {
        try {
          if (url.origin === new URL(applicationOrigin).origin) return { ok: false, reason: 'application-origin' }
        } catch (_bad) { /* 无效应用源不能授权任何目标 */ }
      }
      return { ok: true, target: { kind: url.protocol === 'https:' ? 'https' : 'http', url: url.href, title: url.hostname } }
    }
    return { ok: false, reason: 'protocol' }
  }

  function mount(host, options) {
    var doc = document
    var win = window
    var opts = options || {}
    var ns = typeof opts.ns === 'string' && opts.ns ? opts.ns : DEFAULT_NS
    var appOrigin = typeof opts.appOrigin === 'string' ? opts.appOrigin : ''
    var configUrl = typeof opts.configUrl === 'string' ? opts.configUrl : ''
    var configBase = configUrl ? configUrl.replace(/[^/]*$/, '') : ''
    var getHomeLinks = typeof opts.getHomeLinks === 'function' ? opts.getHomeLinks : null
    var configPromise = null
    var pages = []
    var tabs = new Map()
    var active = ''
    var open = false
    var full = false
    var suppressed = false
    var destroyed = false
    var tabSeq = 0
    var draftDirty = false
    var chatArea = host.parentElement
    // 宽度不持久化：每次 mount / 每次打开面板都用默认宽，拖拽只影响本次打开。
    // 默认宽 = 去掉侧栏后的内容区（#chat-area）宽度的一半。
    function defaultWidth() {
      var area = chatArea && chatArea.clientWidth ? chatArea.clientWidth : win.innerWidth
      return Math.max(MIN_WIDTH, Math.round(area / 2))
    }
    var width = defaultWidth()
    var onChange = typeof opts.onChange === 'function' ? opts.onChange : null

    // ---------- DOM（结构照 GUI：pane = 拖宽把手 + tab 条 + 工具栏 + 内容） ----------
    host.classList.add('dsb-host')
    host.hidden = true
    var pane = el('div', 'dsb-pane')
    var divider = el('div', 'dsb-divider', { 'aria-hidden': 'true' })
    var strip = el('div', 'dsb-tabStrip', { role: 'tablist' })
    var stripTabs = el('div', 'dsb-stripTabs')
    var stripFill = el('div', 'dsb-stripFill')
    var stripChrome = el('div', 'dsb-stripChrome')
    var fullBtn = el('button', 'dsb-iconButton', { type: 'button', title: '全屏', 'aria-label': '全屏', 'aria-pressed': 'false' })
    fullBtn.innerHTML = EXPAND
    var collapseBtn = el('button', 'dsb-iconButton', { type: 'button', 'aria-label': '收起浏览器', title: '收起浏览器' })
    collapseBtn.innerHTML = PANEL_LEFT
    stripChrome.appendChild(fullBtn)
    stripChrome.appendChild(collapseBtn)
    strip.appendChild(stripTabs)
    strip.appendChild(stripFill)
    strip.appendChild(stripChrome)

    var rootBox = el('div', 'dsb-root')
    var form = el('form', 'dsb-toolbar', { autocomplete: 'off' })
    var btnBack = el('button', 'dsb-tool', { type: 'button', title: '后退', 'aria-label': '后退' })
    btnBack.innerHTML = ICONS.back
    var btnForward = el('button', 'dsb-tool', { type: 'button', title: '前进', 'aria-label': '前进' })
    btnForward.innerHTML = ICONS.forward
    var btnReload = el('button', 'dsb-tool', { type: 'button', title: '刷新', 'aria-label': '刷新' })
    btnReload.innerHTML = ICONS.reload
    var addressBox = el('div', 'dsb-addressBox')
    var address = el('input', 'dsb-address', { type: 'text', spellcheck: 'false', 'aria-label': '网址', placeholder: '输入 HTTP(S) 地址' })
    address.autocomplete = 'off'
    var addressChanged = el('span', 'dsb-addressChanged')
    addressChanged.textContent = 'URL 已变化'
    addressChanged.hidden = true
    var btnGo = el('button', 'dsb-tool dsb-addressGo', { type: 'submit', title: '前往', 'aria-label': '前往' })
    btnGo.innerHTML = ICONS.go
    addressBox.appendChild(address)
    addressBox.appendChild(addressChanged)
    addressBox.appendChild(btnGo)
    var btnExternal = el('button', 'dsb-tool', { type: 'button', title: '在系统浏览器中打开', 'aria-label': '在系统浏览器中打开' })
    btnExternal.innerHTML = ICONS.external
    form.appendChild(btnBack)
    form.appendChild(btnForward)
    form.appendChild(btnReload)
    form.appendChild(addressBox)
    form.appendChild(btnExternal)

    var failure = el('div', 'dsb-failure', { role: 'status' })
    failure.hidden = true
    var content = el('div', 'dsb-content', { 'aria-busy': 'false' })
    var body = el('div', 'dsb-tabHostBody')
    var placeholder = el('div', 'dsb-placeholder')
    var start = el('div', 'dsb-start')
    var startForm = el('form', 'dsb-startSearch', { autocomplete: 'off' })
    var startMag = el('span', 'dsb-startMag')
    startMag.innerHTML = ICONS.mag
    var startInput = el('input', 'dsb-startInput', { type: 'text', spellcheck: 'false', placeholder: '搜索或输入 Web 地址', 'aria-label': '搜索或输入 Web 地址' })
    startInput.autocomplete = 'off'
    var startGo = el('button', 'dsb-startGo', { type: 'submit', title: '打开', 'aria-label': '打开' })
    startGo.textContent = '打开'
    startForm.appendChild(startMag)
    startForm.appendChild(startInput)
    startForm.appendChild(startGo)
    var startGrid = el('div', 'dsb-startGrid')
    start.appendChild(startForm)
    start.appendChild(startGrid)
    placeholder.appendChild(start)
    content.appendChild(body)
    content.appendChild(placeholder)
    rootBox.appendChild(form)
    rootBox.appendChild(failure)
    rootBox.appendChild(content)
    pane.appendChild(divider)
    pane.appendChild(strip)
    pane.appendChild(rootBox)
    host.replaceChildren(pane)

    host.style.width = width + 'px'
    if (chatArea) chatArea.style.setProperty('--dsb-width', width + 'px')

    // ---------- 内部页配置（Config/tabs.json，校验同旧组件） ----------
    function loadPages() {
      if (!configUrl) return Promise.resolve([])
      if (configPromise) return configPromise
      configPromise = win.fetch(configUrl, { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error('配置文件读取失败（HTTP ' + res.status + '）')
          return res.json()
        })
        .then(function (data) {
          var list = Array.isArray(data && data.pages) ? data.pages : []
          var out = []
          for (var i = 0; i < list.length; i++) {
            var p = list[i]
            if (!p || typeof p.id !== 'string' || !p.id || typeof p.url !== 'string' || !p.url) continue
            var resolved
            try { resolved = new URL(p.url, configBase ? new URL(configBase, win.location.href).href : win.location.href) } catch (_bad) { continue }
            if (resolved.origin !== win.location.origin) continue
            if (configBase && resolved.href.indexOf(new URL(configBase, win.location.href).href) !== 0) continue
            if (resolved.username || resolved.password) continue
            out.push({
              id: p.id,
              title: typeof p.title === 'string' && p.title ? p.title : p.id,
              url: resolved.href,
              ns: typeof p.ns === 'string' && p.ns ? p.ns : p.id,
              openCmd: typeof p.openCmd === 'string' && p.openCmd ? p.openCmd : 'fileopen'
            })
          }
          pages = out
          return out
        })
        .catch(function () {
          pages = []
          return []
        })
      return configPromise
    }
    if (configUrl) loadPages()

    // ---------- 标签状态 ----------
    function blankTab() {
      tabSeq += 1
      return {
        id: 't' + tabSeq,
        home: true,
        kind: 'web',
        frameDepth: 0,
        frameUrl: '',
        customAddress: '',
        title: '',
        entries: [],
        index: -1,
        revision: 0,
        nav: { status: 'empty', revision: 0 },
        failure: '',
        loadError: false,
        frame: null,
        cell: null,
        chip: null,
        page: null,
        pageKey: '',
        pageReady: false,
        pageWaiters: [],
        pagePending: null
      }
    }

    function activeTab() { return active ? tabs.get(active) : undefined }
    function currentTarget(tab) {
      if (!tab) return undefined
      return tab.index < 0 ? undefined : tab.entries[tab.index]
    }
    function currentUrl(tab) {
      var target = currentTarget(tab)
      return target ? target.url : ''
    }
    function isHomeTarget(target) { return !!(target && target.home) }
    function isFileTarget(target) { return !!(target && target.file) }
    function baseNameOf(p) {
      var s = String(p || '').replace(/[\\/]+$/, '')
      var parts = s.split(/[\\/]/)
      return parts[parts.length - 1] || s
    }
    function canGoBack(tab) { return !!tab && tab.nav.status !== 'unknown' && tab.index > 0 }
    function canGoForward(tab) { return !!tab && tab.nav.status !== 'unknown' && tab.index >= 0 && tab.index < tab.entries.length - 1 }
    function tabLabel(tab) {
      if (tab.home) return '起始页'
      var target = currentTarget(tab)
      return tab.title || (target && target.title) || (tab.kind === 'page' ? '内部页' : '新标签页')
    }

    function snapshot() {
      var tab = activeTab()
      var target = currentTarget(tab)
      return {
        ns: ns,
        open: open,
        full: full,
        width: width,
        status: tab ? tab.nav.status : 'empty',
        url: target ? target.url : '',
        title: tab ? (target ? tabLabel(tab) : tab.title) : '',
        canGoBack: canGoBack(tab) || !!(tab && tab.kind === 'web' && (tab.frameDepth || 0) > 0),
        canGoForward: canGoForward(tab),
        frameDepth: tab ? (tab.frameDepth || 0) : 0,
        loading: !!tab && tab.nav.status === 'loading',
        failure: tab && tab.failure ? tab.failure : null,
        loadError: !!tab && tab.loadError,
        historyLength: tab ? tab.entries.length : 0,
        historyIndex: tab ? tab.index : -1,
        active: tab ? tab.id : '',
        page: tab && tab.page ? tab.page : '',
        pages: pages.map(function (p) { return { id: p.id, title: p.title } }),
        tabs: Array.from(tabs.values()).map(function (x) {
          var tabUrl = x.kind === 'page' && x.page === 'files' ? (x.filePath || '') : currentUrl(x)
          return { id: x.id, title: tabLabel(x), url: tabUrl, active: x.id === active }
        })
      }
    }

    // ---------- 布局 ----------
    function applyVisibility() {
      if (destroyed) return
      var show = open && !suppressed
      var fullShow = show && full
      host.hidden = !show
      host.classList.toggle('dsb-full', fullShow)
      if (chatArea) {
        chatArea.classList.toggle('has-browser', show && tabs.size > 0)
        chatArea.classList.toggle('dsb-fullscreen', fullShow)
        chatArea.style.setProperty('--dsb-width', width + 'px')
      }
      host.style.width = fullShow ? '100%' : width + 'px'
      divider.hidden = fullShow
      fullBtn.innerHTML = fullShow ? COLLAPSE_FULL : EXPAND
      fullBtn.title = fullShow ? '还原' : '全屏'
      fullBtn.setAttribute('aria-label', fullShow ? '还原' : '全屏')
      fullBtn.setAttribute('aria-pressed', String(fullShow))
      if (onChange) { try { onChange(show) } catch (_e) { /* 宿主回调异常不影响组件 */ } }
    }

    // ---------- tab 条 ----------
    function buildChip(tab) {
      var chip = el('div', 'dsb-tab', { role: 'tab', tabindex: '-1' })
      chip.dataset.tabId = tab.id
      var title = el('div', 'dsb-tabTitle')
      title.innerHTML = GLOBE + '<span class="dsb-tabText"></span>'
      title.querySelector('.dsb-tabText').textContent = tabLabel(tab)
      var close = el('button', 'dsb-tabClose', { type: 'button', 'aria-label': '关闭标签', title: '关闭标签' })
      close.innerHTML = CLOSE
      close.addEventListener('click', function (event) {
        event.stopPropagation()
        closeTab(tab.id)
      })
      chip.appendChild(title)
      chip.appendChild(close)
      chip.addEventListener('click', function () { activate(tab.id) })
      chip.addEventListener('auxclick', function (event) {
        if (event.button === 1) { event.preventDefault(); closeTab(tab.id) }
      })
      tab.chip = chip
      return chip
    }

    function renderStrip() {
      stripTabs.replaceChildren()
      // 起始页是隐式标签页：不生成顶栏 chip（用户新消息 2026-12-06）。
      var list = Array.from(tabs.values()).filter(function (tab) { return !tab.home })
      for (var i = 0; i < list.length; i++) {
        if (i > 0) stripTabs.appendChild(el('div', 'dsb-slot'))
        var tab = list[i]
        var chip = buildChip(tab)
        chip.classList.toggle('dsb-tabActive', tab.id === active)
        chip.setAttribute('aria-selected', String(tab.id === active))
        chip.tabIndex = tab.id === active ? 0 : -1
        stripTabs.appendChild(chip)
      }
    }

    function syncCells() {
      tabs.forEach(function (tab) {
        if (tab.cell) tab.cell.hidden = tab.id !== active
      })
    }

    // ---------- 工具栏 / 占位 ----------
    var homeTilesSig = ''
    var homeTilesSeq = 0

    // 起始页磁贴：宿主给链接（本项目每个 preview 各一项，含独立名称），内容不变不重建。
    function paintHomeTiles(links) {
      var list = Array.isArray(links) ? links : []
      var sig = ''
      for (var i = 0; i < list.length; i++) {
        var item = list[i]
        if (!item) continue
        sig += String(item.url || '') + '|' + String(item.page || '') + '|' + String(item.name) + '|' + String(item.localName || '') + '\n'
      }
      if (sig === homeTilesSig && startGrid.childNodes.length) return
      homeTilesSig = sig
      startGrid.replaceChildren()
      for (var j = 0; j < list.length; j++) {
        var link = list[j]
        if (!link) continue
        var isPage = typeof link.page === 'string' && link.page
        if (!isPage && (typeof link.url !== 'string' || !link.url)) continue
        var name = typeof link.name === 'string' && link.name ? link.name : (link.url || link.page)
        var tile = el('button', 'dsb-startTile', { type: 'button', title: isPage ? name : link.url })
        if (isPage) {
          tile.dataset.page = link.page
          tile.dataset.path = typeof link.path === 'string' ? link.path : ''
        } else {
          tile.dataset.url = link.url
          if (typeof link.localName === 'string' && link.localName) tile.dataset.localName = link.localName
        }
        var mark = el('span', 'dsb-startMark' + (link.color ? ' tinted' : ''))
        if (link.color) mark.style.setProperty('--tile', link.color)
        mark.textContent = typeof link.mark === 'string' && link.mark ? link.mark : name.slice(0, 1).toUpperCase()
        var nameEl = el('span', 'dsb-startName')
        nameEl.textContent = name
        tile.appendChild(mark)
        tile.appendChild(nameEl)
        startGrid.appendChild(tile)
      }
    }

    function renderHomeTiles() {
      if (!getHomeLinks) { paintHomeTiles([]); return }
      var result
      try { result = getHomeLinks() } catch (_e) { result = [] }
      if (result && typeof result.then === 'function') {
        var seq = ++homeTilesSeq
        result.then(function (links) {
          if (destroyed || seq !== homeTilesSeq) return
          paintHomeTiles(links)
        }, function () {
          if (destroyed || seq !== homeTilesSeq) return
          paintHomeTiles([])
        })
        return
      }
      homeTilesSeq += 1
      paintHomeTiles(result)
    }

    // 起始页可达同源 /preview/（静态预览）与 /backend/（网关代理的项目后端）；普通地址仍走 parseAddress 白名单。
    function homeTarget(value) {
      var raw = String(value == null ? '' : value).trim()
      if (!raw) return null
      var url
      try { url = new URL(raw, win.location.href) } catch (_e) { return null }
      if (url.origin !== win.location.origin) return null
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      if (url.pathname.indexOf('/preview/') !== 0 && url.pathname.indexOf('/backend/') !== 0) return null
      var target = { kind: 'web', url: url.href, title: '项目预览' }
      var scopeMatch = /^\/(backend|preview)\/([^/]+)/.exec(url.pathname)
      if (scopeMatch) {
        target.scope = scopeMatch[1]
        try { target.label = decodeURIComponent(scopeMatch[2]) } catch (_bad) { target.label = scopeMatch[2] }
        // 每个项目都有自己的网址：静态预览默认用项目 label，后端项目的显示名可由宿主/页面覆盖。
        if (target.scope === 'preview') target.localName = target.label
      }
      return target
    }

    // 地址栏本地路径：盘符/UNC/带反斜杠/以 / 或 ./ ../ 开头（http(s) 地址不算）。
    function looksLikeLocalPath(value) {
      var s = String(value == null ? '' : value).trim()
      if (!s || /:\/\//.test(s)) return false
      return /^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s) || /^\.{1,2}[\\/]/.test(s) || /^[\\/]/.test(s)
    }

    function navigateFromHome(value, localName) {
      var tab = activeTab()
      if (!tab) return
      var internal = homeTarget(value)
      if (!internal) { loadUrl(value); return }
      if (localName) internal.localName = localName
      clearPage(tab)
      draftDirty = false
      var target = currentTarget(tab)
      if (target && target.url === internal.url) beginLoad(tab, internal)
      else beginNavigate(tab, internal)
    }

    // 后端项目（/backend/<label>/…）地址栏显示逻辑地址 local:<应用名>/<路由>；
    // 路由取 iframe 当前 URL 去掉 /backend/<label>/ 前缀（整页导航后由历史桥回填）。
    function localAddressOf(tab, target) {
      if (!target) return ''
      if (tab && tab.customAddress) return tab.customAddress
      if (!target.localName) return target.url || ''
      var raw = (tab && tab.frameUrl) || target.url || ''
      try {
        var u = new URL(raw, win.location.href)
        var scope = target.scope || (u.pathname.indexOf('/backend/') === 0 ? 'backend' : 'preview')
        var prefix = target.label ? '/' + scope + '/' + encodeURIComponent(target.label) + '/' : ''
        var route = prefix && u.pathname.indexOf(prefix) === 0 ? u.pathname.slice(prefix.length) : u.pathname.replace(/^\//, '')
        if (route === 'app.html') route = ''
        if (target.scope === 'preview' || scope === 'preview') {
          // 静态项目网址直接复用项目 label。
          if (!target.localName) target.localName = target.label
        }
        return 'local:' + target.localName + '/' + route + u.search + u.hash
      } catch (_e) {
        return 'local:' + target.localName + '/'
      }
    }

    function syncToolbar() {
      var tab = activeTab()
      var target = currentTarget(tab)
      var homeTarget = isHomeTarget(target)
      var filesTab = !!(tab && tab.kind === 'page' && tab.page === 'files')
      var unknown = !!tab && tab.nav.status === 'unknown'
      btnBack.disabled = !canGoBack(tab) && !(tab && tab.kind === 'web' && (tab.frameDepth || 0) > 0)
      btnForward.disabled = !canGoForward(tab)
      btnReload.disabled = filesTab ? false : (!target || homeTarget)
      btnExternal.disabled = filesTab ? true : (!target || homeTarget || unknown || (!!tab && tab.kind === 'page'))
      if (!draftDirty) address.value = filesTab ? (tab.filePath || '') : (target ? localAddressOf(tab, target) : '')
      address.classList.toggle('dsb-addressUnknown', unknown)
      addressChanged.hidden = !unknown
      var text = ''
      if (tab && tab.failure) text = REASONS[tab.failure] || '地址无效'
      else if (tab && tab.loadError) text = '页面加载失败（目标站点可能拒绝嵌入或网络不可达）'
      failure.textContent = text
      failure.hidden = text === ''
      content.setAttribute('aria-busy', String(!!tab && tab.nav.status === 'loading'))
      placeholder.hidden = !tab || !!tab.frame
      if (tab && !tab.frame && tab.home) renderHomeTiles()
    }

    function sync() {
      if (destroyed) return
      applyVisibility()
      syncCells()
      syncToolbar()
      renderStrip()
    }

    // ---------- iframe ----------
    var NO_SCROLLBAR_CSS = 'html,body{scrollbar-width:none!important;-ms-overflow-style:none!important}' +
      'html::-webkit-scrollbar,body::-webkit-scrollbar,html *::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}'

    function hideFrameScrollbars(frame) {
      try {
        var inner = frame.contentDocument
        if (!inner || !inner.documentElement) return
        var tag = inner.getElementById('dsb-no-scrollbar')
        if (!tag) {
          tag = inner.createElement('style')
          tag.id = 'dsb-no-scrollbar'
          ;(inner.head || inner.documentElement).appendChild(tag)
        }
        tag.textContent = NO_SCROLLBAR_CSS
      } catch (_crossOrigin) { /* 跨源文档无法注入 */ }
    }

    // iframe 内 history 深度桥（同源内部页/项目预览）：页面用 pushState 导航时上报可后退层数，
    // 使「后退」按钮对该项目内部路由生效（否则宿主历史只有一项，按钮恒禁用）。
    function installFrameHistoryBridge(tab, frame) {
      if (tab.kind !== 'web') return
      try {
        var w = frame.contentWindow
        if (!w || w === win) return
        if (typeof w.__dsbHistoryDepth !== 'number') w.__dsbHistoryDepth = 0
        // 宿主注入的桥运行在宿主脚本上下文：直接改 tab 状态。不能走 postMessage——
        // 由宿主调用 w.parent.postMessage 时 event.source 是宿主自身，tabByWindow 匹配不到。
        var report = function () {
          tab.frameDepth = Math.max(0, w.__dsbHistoryDepth || 0)
          try { tab.frameUrl = String(w.location.href || '') } catch (_e) { /* 忽略 */ }
          sync()
        }
        // 优先 Navigation API：currentEntry.index 跨同源整页导航 / hash / SPA 都准确（门面 → app.html 也计数）。
        // 注意：sandbox iframe 里 addEventListener 可能被拒；绑定失败必须回退 pushState 包装，不能静默失效。
        var nav = w.navigation
        var navReady = false
        if (nav && typeof nav.addEventListener === 'function') {
          var syncNav = function () {
            try {
              var entry = nav.currentEntry
              w.__dsbHistoryDepth = Math.max(0, entry && typeof entry.index === 'number' ? entry.index : 0)
              report()
            } catch (_e) { /* 忽略 */ }
          }
          // 每次 load 都复核绑定：同源整页导航若重建了 window，标志与监听会丢失，这里补绑。
          if (w.__dsbNavBound) {
            navReady = true
          } else {
            try {
              nav.addEventListener('currententrychange', syncNav)
              w.__dsbNavBound = true
              navReady = true
            } catch (_e) { navReady = false }
          }
          if (navReady) syncNav()
        }
        if (!navReady) {
          if (!w.__dsbPushBound) {
            w.__dsbPushBound = true
            var h = w.history
            var push = h.pushState
            h.pushState = function () {
              var ret = push.apply(h, arguments)
              w.__dsbHistoryDepth += 1
              report()
              return ret
            }
            w.addEventListener('popstate', function () {
              if (w.__dsbHistoryDepth > 0) w.__dsbHistoryDepth -= 1
              report()
            })
            report()
          } else {
            report()
          }
        }
      } catch (_crossOrigin) { /* 跨源文档无法桥接，只用宿主历史 */ }
    }

    function renderFrame(tab, target, revision) {
      if (tab.frame && tab.frame.parentNode) tab.frame.parentNode.removeChild(tab.frame)
      var frame = doc.createElement('iframe')
      frame.className = 'dsb-frame'
      frame.title = target.title
      frame.referrerPolicy = 'no-referrer'
      frame.setAttribute('sandbox', tab.kind === 'page' ? INTERNAL_SANDBOX : WEB_SANDBOX)
      frame.src = target.url
      frame.addEventListener('load', function () {
        hideFrameScrollbars(frame)
        handleLoaded(tab, revision)
        syncFrameTheme(tab)
        installFrameHistoryBridge(tab, frame)
      })
      frame.addEventListener('error', function () { handleFailed(tab, revision) })
      tab.cell.appendChild(frame)
      tab.frame = frame
      placeholder.hidden = true
    }

    // ---------- 导航 ----------
    function beginLoad(tab, target) {
      // 起始页一经导航即转为普通标签页（顶栏开始出现 chip）。
      tab.home = false
      tab.frameDepth = 0
      tab.frameUrl = ''
      tab.customAddress = ''
      tab.revision += 1
      var revision = tab.revision
      tab.nav = { status: 'loading', revision: revision }
      tab.failure = ''
      tab.loadError = false
      tab.title = target.title || ''
      draftDirty = false
      renderFrame(tab, target, revision)
      sync()
    }

    function beginNavigate(tab, target) {
      // 起始页入历史栈：从起始页打开页面后按「后退」回到起始页。
      if (tab.home) {
        tab.entries = [{ home: true, url: '', title: '起始页' }]
        tab.index = 0
      }
      tab.entries = tab.entries.slice(0, tab.index + 1).concat([target])
      if (tab.entries.length > MAX_HISTORY) tab.entries.splice(0, tab.entries.length - MAX_HISTORY)
      tab.index = tab.entries.length - 1
      beginLoad(tab, target)
    }

    function clearPage(tab) {
      // 内部页转普通页时丢弃内部页历史（其 URL 不再按页面沙箱解释）。
      if (tab.page) { tab.entries = []; tab.index = -1 }
      tab.kind = 'web'
      tab.page = null
      tab.pageKey = ''
      tab.pageReady = false
      tab.pageWaiters = []
      tab.pagePending = null
    }

    function handleLoaded(tab, revision) {
      if (destroyed || revision !== tab.nav.revision) return
      if (tab.nav.status === 'loading') {
        tab.nav = { status: 'known', revision: revision }
        try {
          var title = tab.frame && tab.frame.contentDocument && String(tab.frame.contentDocument.title || '').trim()
          if (title) tab.title = title
        } catch (_crossOrigin) { /* 跨源页面沿用域名标题 */ }
        sync()
      } else if (tab.nav.status === 'known') {
        tab.nav = { status: 'unknown', revision: revision }
        sync()
      }
    }

    function handleFailed(tab, revision) {
      if (destroyed || revision !== tab.nav.revision) return
      tab.loadError = true
      sync()
    }

    // 内部页跟随宿主主题（2026-11-30）：iframe 是独立文档，宿主 CSS 令牌不会继承，
    // 且页面打开后切换昼夜不会重载。这里把宿主当前令牌值写进 iframe 根，并同步 data-theme。
    var THEME_VARS = [
      '--chat-bg', '--bg', '--plane', '--field-2', '--text', '--text-2', '--text-3',
      '--border-soft', '--hover', '--ink', '--ink-2', '--ink-4', '--hairline-2',
      '--card-bg', '--accent', '--danger', '--blue', '--mono', '--sans', '--radius',
    ]
    function syncFrameTheme(tab) {
      if (!tab || tab.kind !== 'page' || !tab.frame) return
      var rootEl, hostStyle
      try {
        rootEl = tab.frame.contentDocument && tab.frame.contentDocument.documentElement
        hostStyle = win.getComputedStyle(doc.documentElement)
      } catch (_e) {
        return
      }
      if (!rootEl || !hostStyle) return
      var dark = doc.documentElement.getAttribute('data-theme') === 'dark'
      if (dark) rootEl.setAttribute('data-theme', 'dark')
      else rootEl.removeAttribute('data-theme')
      for (var i = 0; i < THEME_VARS.length; i++) {
        var value = hostStyle.getPropertyValue(THEME_VARS[i]).trim()
        if (value) rootEl.style.setProperty(THEME_VARS[i], value)
      }
    }
    function syncAllFrameThemes() {
      tabs.forEach(function (tab) { syncFrameTheme(tab) })
    }
    try {
      new MutationObserver(syncAllFrameThemes).observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      })
    } catch (_e) { /* 老浏览器无 MutationObserver：只保留加载时同步 */ }

    function loadUrl(value) {
      var tab = activeTab()
      if (!tab) return
      var raw = String(value == null ? '' : value).trim()
      // 逻辑地址 local:<应用名>/<路由>：按当前标签的后端前缀还原为真实 /backend 地址。
      var localHit = /^local:([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/.exec(raw)
      if (localHit) {
        var cur = currentTarget(tab)
        var localName = localHit[1]
        var curName = cur && (cur.localName || (cur.scope === 'preview' ? cur.label : ''))
        if (cur && curName === localName && cur.label) {
          var curScope = cur.scope || (String(cur.url || '').indexOf('/backend/') === 0 ? 'backend' : 'preview')
          var localUrl = '/' + curScope + '/' + encodeURIComponent(cur.label) + '/' + (localHit[2] || '').replace(/^\//, '') + (localHit[3] || '') + (localHit[4] || '')
          var localTarget = homeTarget(localUrl)
          if (localTarget) {
            localTarget.localName = localName
            clearPage(tab)
            draftDirty = false
            beginNavigate(tab, localTarget)
            return
          }
        }
        tab.failure = 'invalid'
        sync()
        return
      }
      var internal = homeTarget(raw)
      if (internal) {
        clearPage(tab)
        draftDirty = false
        var current = currentTarget(tab)
        if (current && current.url === internal.url) beginLoad(tab, internal)
        else beginNavigate(tab, internal)
        return
      }
      if (looksLikeLocalPath(raw)) {
        draftDirty = false
        if (tab.kind === 'page' && tab.page === 'files') { openFileEntry(tab, { path: raw }); return }
        openPage('files', { path: raw })
        return
      }
      var parsed = parseAddress(value, appOrigin)
      if (!parsed.ok) {
        tab.failure = parsed.reason
        sync()
        return
      }
      clearPage(tab)
      var target = currentTarget(tab)
      if (target && target.url === parsed.target.url) beginLoad(tab, target)
      else beginNavigate(tab, parsed.target)
    }

    // ---------- 内部页 ----------
    function tabByWindow(source) {
      var found
      tabs.forEach(function (tab) {
        if (!found && tab.frame && tab.frame.contentWindow === source) found = tab
      })
      return found
    }

    function pageKeyOf(page, payload) {
      return page.id + '|' + ((payload && payload.label) || '') + '|' + ((payload && payload.session) || '')
    }

    function pageUrl(page, payload) {
      var url = page.url
      var query = []
      for (var key in payload || {}) {
        if (!Object.prototype.hasOwnProperty.call(payload, key)) continue
        var value = payload[key]
        if (value === undefined || value === null) continue
        if (typeof value !== 'string' && typeof value !== 'number') continue
        query.push(encodeURIComponent(key) + '=' + encodeURIComponent(value))
      }
      var theme = 'light'
      try { if (doc.documentElement.getAttribute('data-theme') === 'dark') theme = 'dark' } catch (_e) { /* 忽略 */ }
      query.push('theme=' + theme)
      if (!query.length) return url
      return url + (url.indexOf('?') >= 0 ? '&' : '?') + query.join('&')
    }

    function findPage(id) {
      for (var i = 0; i < pages.length; i++) if (pages[i].id === id) return pages[i]
      return null
    }

    function askPageCmd(tab, page, cmd, payload) {
      var args = payload && typeof payload === 'object' ? payload : {}
      var send = function () {
        return new Promise(function (resolve) {
          if (!tab.frame || !tab.frame.contentWindow) { resolve({ ok: false, error: '内部页未就绪' }); return }
          var timer = setTimeout(function () {
            if (tab.pagePending && tab.pagePending.cmd === cmd) {
              tab.pagePending = null
              resolve({ ok: false, error: '内部页响应超时' })
            }
          }, 15000)
          tab.pagePending = {
            cmd: cmd,
            resolve: function (result) { clearTimeout(timer); resolve(result) }
          }
          try {
            tab.frame.contentWindow.postMessage({ type: page.ns + '-cmd', cmd: cmd, args: args }, '*')
          } catch (error) {
            tab.pagePending = null
            clearTimeout(timer)
            resolve({ ok: false, error: String((error && error.message) || error) })
          }
        })
      }
      if (tab.pageReady) return send()
      return new Promise(function (resolve) {
        var settled = false
        var timer = setTimeout(function () {
          if (settled) return
          settled = true
          resolve({ ok: false, error: '内部页加载超时' })
        }, 15000)
        tab.pageWaiters.push(function () {
          if (settled) return
          settled = true
          clearTimeout(timer)
          send().then(resolve)
        })
      })
    }

    function askPage(tab, page, payload) {
      return askPageCmd(tab, page, page.openCmd, payload)
    }

    function refreshPageTitle(tab) {
      try {
        var title = tab.frame && tab.frame.contentDocument && String(tab.frame.contentDocument.title || '').trim()
        if (title) { tab.title = title; sync() }
      } catch (_e) { /* 忽略 */ }
    }

    function openPage(id, payload) {
      var pid = String(id == null ? '' : id).trim()
      if (!pid) return Promise.resolve({ ok: false, error: 'page 需要 id' })
      return loadPages().then(function (list) {
        var page = null
        for (var i = 0; i < list.length; i++) if (list[i].id === pid) { page = list[i]; break }
        if (!page) return { ok: false, error: 'Config 未声明内部页：' + pid }
        open = true
        var key = pageKeyOf(page, payload)
        var tab = null
        tabs.forEach(function (item) { if (!tab && item.pageKey === key) tab = item })
        if (!tab) {
          var current = activeTab()
          var pristine = current && current.home && !current.entries.length && !current.frame
          tab = pristine ? current : addTab(false)
          clearPage(tab)
          tab.kind = 'page'
          tab.page = page.id
          tab.pageKey = key
          // 内部页带 name（如代理会话页）时标签先用「<名称>的消息」，iframe 落地后再以 document.title 校正。
          var initialTitle = payload && typeof payload.name === 'string' && payload.name
            ? payload.name + '的消息'
            : page.title
          var target = { url: pageUrl(page, payload), title: initialTitle }
          if (page.id === 'files') {
            // 目录标签页：历史项按真实路径记，地址栏显示绝对路径。
            var filesPath = payload && typeof payload.path === 'string' ? payload.path : ''
            if (filesPath) initialTitle = baseNameOf(filesPath)
            tab.filePath = filesPath
            target.file = true
            target.path = filesPath
            target.abs = ''
          }
          tab.title = initialTitle
          tab.entries = [target]
          tab.index = 0
          active = tab.id
          beginLoad(tab, target)
        } else {
          active = tab.id
          if (page.id === 'files' && payload && typeof payload.path === 'string' && payload.path) {
            askPageCmd(tab, page, 'open', { path: payload.path, force: true })
          }
        }
        sync()
        return askPage(tab, page, payload).then(function (result) {
          if (!result || result.ok !== false) refreshPageTitle(tab)
          return result && result.ok === false ? result : snapshot()
        })
      })
    }

    // ---------- 标签操作 ----------
    function createCell(tab) {
      var cell = el('div', 'dsb-tabCell')
      cell.hidden = true
      body.appendChild(cell)
      tab.cell = cell
    }

    function addTab(activateNow) {
      var tab = blankTab()
      createCell(tab)
      tabs.set(tab.id, tab)
      if (activateNow !== false) active = tab.id
      else if (!active) active = tab.id
      sync()
      return tab
    }

    function activate(id) {
      if (!tabs.has(id) || active === id) return
      active = id
      draftDirty = false
      sync()
    }

    function closeTab(id) {
      var tab = tabs.get(id)
      if (!tab || tab.home) return
      var order = Array.from(tabs.keys())
      var index = order.indexOf(id)
      if (tab.frame && tab.frame.parentNode) tab.frame.parentNode.removeChild(tab.frame)
      if (tab.cell) tab.cell.remove()
      tabs.delete(id)
      if (tabs.size === 0) {
        active = ''
        open = false
        sync()
        return
      }
      if (active === id) active = order[Math.max(0, Math.min(index, order.length - 2))]
      sync()
    }

    function showPanel() {
      open = true
      // 每次新打开恢复默认大小与普通视图；拖拽宽度/全屏只在本次打开期间有效，不落盘。
      full = false
      width = defaultWidth()
      if (tabs.size === 0) addTab()
      sync()
    }

    function closePanel() {
      open = false
      sync()
    }

    function toggleFull() {
      full = !full
      sync()
    }

    // ---------- 命令 ----------
    function openTab(url, localName) {
      showPanel()
      if (!url) return snapshot()
      var internal = homeTarget(url)
      if (internal) {
        if (localName) internal.localName = localName
        var homeTab = activeTab()
        var homePristine = homeTab && homeTab.home && !homeTab.entries.length && !homeTab.frame
        if (!homePristine) homeTab = addTab()
        clearPage(homeTab)
        beginNavigate(homeTab, internal)
        return snapshot()
      }
      var parsed = parseAddress(url, appOrigin)
      if (!parsed.ok) {
        var current = activeTab()
        if (current) { current.failure = parsed.reason; sync() }
        return { ok: false, error: REASONS[parsed.reason] || '地址无效', reason: parsed.reason }
      }
      var tab = activeTab()
      var pristine = tab && tab.home && !tab.entries.length && !tab.frame
      if (!pristine) tab = addTab()
      clearPage(tab)
      beginNavigate(tab, parsed.target)
      return snapshot()
    }

    function loadAddress(url) {
      var parsed = parseAddress(url, appOrigin)
      if (!parsed.ok) {
        var tab = activeTab()
        if (tab) { tab.failure = parsed.reason; sync() }
        return { ok: false, error: REASONS[parsed.reason] || '地址无效', reason: parsed.reason }
      }
      showPanel()
      var current = activeTab()
      if (!current) current = addTab()
      var target = currentTarget(current)
      clearPage(current)
      if (target && target.url === parsed.target.url) beginLoad(current, target)
      else beginNavigate(current, parsed.target)
      return snapshot()
    }

    // 历史项 = 起始页：撤掉 iframe、恢复起始页内容（不重新导航）。
    function showHomeTab(tab) {
      if (tab.frame && tab.frame.parentNode) tab.frame.parentNode.removeChild(tab.frame)
      tab.frame = null
      tab.home = true
      tab.kind = 'web'
      tab.page = null
      tab.pageKey = ''
      tab.pageReady = false
      tab.pageWaiters = []
      tab.pagePending = null
      tab.failure = ''
      tab.loadError = false
      tab.title = ''
      tab.nav = { status: 'empty', revision: tab.revision }
      draftDirty = false
      sync()
    }

    // 目录标签页的历史项：让内部页跳到目标路径（不重建 iframe）。
    function openFileEntry(tab, entry) {
      var page = findPage('files')
      tab.filePath = entry.abs || entry.path || ''
      if (tab.filePath) tab.title = baseNameOf(tab.filePath)
      draftDirty = false
      if (page) askPageCmd(tab, page, 'open', { path: entry.path || '', force: true })
      sync()
    }

    function goBack() {
      var tab = activeTab()
      if (!tab) return snapshot()
      // 项目内部路由（同源 iframe 的 pushState 历史）优先后退，退尽后再回宿主历史。
      if (tab.kind === 'web' && tab.frame && (tab.frameDepth || 0) > 0) {
        try {
          tab.frame.contentWindow.history.back()
          return snapshot()
        } catch (_crossOrigin) { /* 跨源退回宿主历史 */ }
      }
      if (!canGoBack(tab)) return snapshot()
      tab.index -= 1
      var target = tab.entries[tab.index]
      if (isHomeTarget(target)) showHomeTab(tab)
      else if (isFileTarget(target)) openFileEntry(tab, target)
      else beginLoad(tab, target)
      return snapshot()
    }

    function goForward() {
      var tab = activeTab()
      if (!canGoForward(tab)) return snapshot()
      tab.index += 1
      var target = tab.entries[tab.index]
      if (isHomeTarget(target)) showHomeTab(tab)
      else if (isFileTarget(target)) openFileEntry(tab, target)
      else beginLoad(tab, target)
      return snapshot()
    }

    function reload() {
      var tab = activeTab()
      var target = currentTarget(tab)
      if (!tab) return snapshot()
      if (tab.kind === 'page' && tab.page === 'files') {
        var filePage = findPage('files')
        if (filePage) askPageCmd(tab, filePage, 'refresh', {})
        return snapshot()
      }
      if (!target || isHomeTarget(target)) return snapshot()
      // 同源帧原地 reload：保留 iframe 当前 path/hash（如 app.html#/detail…）与地址栏，
      // 避免重建回初始磁贴 URL 丢位置。跨源按历史桥上报的当前 URL 重载。
      if (tab.kind === 'web' && tab.frame) {
        try {
          var frameWin = tab.frame.contentWindow
          if (frameWin && frameWin.location && frameWin.location.href) {
            // 同一 revision 下把状态切回 loading，避免 reload 的 load 事件被误判成站外跳转。
            tab.nav = { status: 'loading', revision: tab.revision }
            frameWin.location.reload()
            return snapshot()
          }
        } catch (_crossOrigin) { /* 退回当前 URL 重建 */ }
        if (tab.frameUrl) {
          beginLoad(tab, { url: tab.frameUrl, title: target.title, label: target.label, localName: target.localName })
          return snapshot()
        }
      }
      beginLoad(tab, target)
      return snapshot()
    }

    function dispatch(cmd, args) {
      var a = args || {}
      if (cmd === 'open') return Promise.resolve(openTab(a.url, a.localName))
      if (cmd === 'openLocal' && a.localName && a.label) return Promise.resolve(openTab('/backend/' + encodeURIComponent(a.label) + '/' + String(a.path || '').replace(/^\//, ''), a.localName))
      if (cmd === 'load') return Promise.resolve(loadAddress(a.url))
      if (cmd === 'page') return openPage(a.id, a.payload)
      if (cmd === 'back') return Promise.resolve(goBack())
      if (cmd === 'forward') return Promise.resolve(goForward())
      if (cmd === 'reload') return Promise.resolve(reload())
      if (cmd === 'close') { closePanel(); return Promise.resolve(snapshot()) }
      if (cmd === 'state' || cmd === 'locate') return Promise.resolve(snapshot())
      return Promise.resolve({ ok: false, error: '未注册的命令 ' + cmd })
    }

    // ---------- 事件 ----------
    function onMessage(event) {
      var sourceTab = tabByWindow(event.source)
      // 后端页面自报逻辑地址（如 local:localmediabase/video/<hash>）：地址栏优先显示；空串撤销。
      if (event.data && event.data.type === 'floria-side-browser-address' && sourceTab) {
        sourceTab.customAddress = typeof event.data.address === 'string' ? event.data.address.trim() : ''
        sync()
        return
      }
      if (event.data && event.data.type === ns + '-frame-history' && sourceTab) {
        sourceTab.frameDepth = Math.max(0, Number(event.data.depth) || 0)
        if (typeof event.data.url === 'string' && event.data.url) sourceTab.frameUrl = event.data.url
        sync()
        return
      }
      var tab = sourceTab
      if (!tab || !tab.page) return
      var page = null
      for (var i = 0; i < pages.length; i++) if (pages[i].id === tab.page) { page = pages[i]; break }
      if (!page) return
      var data = event.data
      if (!data || data.type !== page.ns + '-event') return
      if (data.ev === 'ready') {
        tab.pageReady = true
        var waiters = tab.pageWaiters.splice(0)
        for (var j = 0; j < waiters.length; j++) waiters[j]()
      } else if (data.ev === 'ack') {
        if (tab.pagePending && data.cmd === tab.pagePending.cmd) {
          var pending = tab.pagePending
          tab.pagePending = null
          pending.resolve(data.ok === false ? { ok: false, error: data.error || '内部页命令失败' } : { ok: true, result: data.result })
        }
      } else if ((data.ev === 'path' || data.ev === 'navigate') && tab.page === 'files') {
        var info = data.data || {}
        var cur = currentTarget(tab)
        if (cur && cur.file) {
          if (info.path) cur.path = info.path
          cur.abs = info.abs || cur.abs || ''
          if (data.ev === 'navigate') {
            var fileEntry = { file: true, url: cur.url, path: info.path || '', abs: info.abs || '', title: baseNameOf(info.abs || info.path) }
            tab.entries = tab.entries.slice(0, tab.index + 1).concat([fileEntry])
            tab.index = tab.entries.length - 1
          }
        }
        tab.filePath = info.abs || tab.filePath
        if (info.abs) tab.title = baseNameOf(info.abs)
        sync()
      }
    }
    win.addEventListener('message', onMessage)

    form.addEventListener('submit', function (event) {
      event.preventDefault()
      loadUrl(address.value)
    })
    address.addEventListener('input', function () { draftDirty = true })
    startForm.addEventListener('submit', function (event) {
      event.preventDefault()
      var href = startHref(startInput.value)
      if (!href) return
      startInput.value = ''
      navigateFromHome(href)
    })
    startGrid.addEventListener('click', function (event) {
      var node = event.target
      while (node && node !== startGrid && !(node.getAttribute && (node.getAttribute('data-url') || node.getAttribute('data-page')))) node = node.parentNode
      if (!node || !node.getAttribute) return
      var pageId = node.getAttribute('data-page')
      if (pageId) { openPage(pageId, { path: node.getAttribute('data-path') || '' }); return }
      var url = node.getAttribute('data-url')
      if (url) navigateFromHome(url, node.getAttribute('data-local-name') || '')
    })
    btnBack.addEventListener('click', function () { goBack() })
    btnForward.addEventListener('click', function () { goForward() })
    btnReload.addEventListener('click', function () { reload() })
    btnExternal.addEventListener('click', function () {
      var tab = activeTab()
      var target = currentTarget(tab)
      if (!tab || !target || tab.kind === 'page' || tab.nav.status === 'unknown') return
      win.open(target.url, '_blank', 'noopener,noreferrer')
    })
    fullBtn.addEventListener('click', function () { toggleFull() })
    collapseBtn.addEventListener('click', function () { closePanel() })

    // 拖宽：指针捕获把 move/up 锁在把手上——指针一旦进入 iframe（独立文档）就收不到
    // move/up，旧实现会出现「向右拖（收窄）无反应、只有向左拖（放宽）生效」且松手后
    // 仍在拖（hover 即动）；setPointerCapture 后跨 iframe 也持续回传。
    divider.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) return
      event.preventDefault()
      var pointerId = event.pointerId
      try { divider.setPointerCapture(pointerId) } catch (_e) { /* 不支持捕获时退回 window */ }
      if (chatArea) chatArea.classList.add('dsb-resizing')
      var startX = event.clientX
      var startWidth = width
      var maxWidth = Math.max(MIN_WIDTH, Math.round(win.innerWidth * 0.7))
      var move = function (moveEvent) {
        if (moveEvent.pointerId !== pointerId) return
        width = Math.max(MIN_WIDTH, Math.min(startWidth + (startX - moveEvent.clientX), maxWidth))
        host.style.width = width + 'px'
        if (chatArea) chatArea.style.setProperty('--dsb-width', width + 'px')
      }
      var up = function (upEvent) {
        if (upEvent.pointerId !== pointerId) return
        divider.removeEventListener('pointermove', move)
        divider.removeEventListener('pointerup', up)
        divider.removeEventListener('pointercancel', up)
        divider.removeEventListener('lostpointercapture', up)
        win.removeEventListener('pointermove', move)
        win.removeEventListener('pointerup', up)
        try { divider.releasePointerCapture(pointerId) } catch (_e) { /* 已释放 */ }
        if (chatArea) chatArea.classList.remove('dsb-resizing')
      }
      divider.addEventListener('pointermove', move)
      divider.addEventListener('pointerup', up)
      divider.addEventListener('pointercancel', up)
      divider.addEventListener('lostpointercapture', up)
      win.addEventListener('pointermove', move)
      win.addEventListener('pointerup', up)
    })

    return {
      open: function (args) { return dispatch('open', args) },
      load: function (args) { return dispatch('load', args) },
      page: function (id, payload) { return openPage(id, payload) },
      back: function () { return goBack() },
      forward: function () { return goForward() },
      reload: function () { return reload() },
      close: function () { closePanel(); return snapshot() },
      state: function () { return snapshot() },
      locate: function () { return snapshot() },
      dispatch: dispatch,
      toggle: function () { if (open) closePanel(); else showPanel() },
      isOpen: function () { return open },
      setSuppressed: function (value) {
        suppressed = !!value
        sync()
      },
      destroy: function () {
        if (destroyed) return
        destroyed = true
        win.removeEventListener('message', onMessage)
        tabs.forEach(function (tab) {
          if (tab.frame && tab.frame.parentNode) tab.frame.parentNode.removeChild(tab.frame)
        })
        tabs.clear()
        if (chatArea) {
          chatArea.classList.remove('has-browser')
          chatArea.classList.remove('dsb-fullscreen')
        }
        host.classList.remove('dsb-full')
        host.replaceChildren()
        host.classList.remove('dsb-host')
        host.hidden = true
      }
    }
  }

  return { mount: mount, parseAddress: parseAddress, GLOBE: GLOBE, PANEL_LEFT: PANEL_LEFT, MAX_URL_LENGTH: MAX_URL_LENGTH, MAX_HISTORY: MAX_HISTORY, WEB_SANDBOX: WEB_SANDBOX }
})()
