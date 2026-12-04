// 侧边浏览器（GUI 形态）：对照 SubPj6-FloriaGUI/src/renderer/js/side-browser 的 dsh 移植版——
// 右列抽屉（默认 460px、左缘拖宽、最小 320px）、chip 式 tab 条（地球 + 标题、分隔槽、+、收起）、
// 地址工具栏（后退/前进/刷新 + 地址框 + 前往 + 系统浏览器打开），空标签显示起始占位。
// 下面两件事沿用 Floria 既有能力，不在 GUI 版里：
//   · 内部页（/browser/Config/tabs.json）：page{id,payload} 打开/复用「编辑标签页」，ready 后投命令；
//   · inline 卡命令面（open/load/page/back/forward/reload/close/state/locate）由宿主注册。
// 安全口径不变：外部地址只收 http/https、拒凭据/自身 origin/超长；iframe 固定 sandbox。
/* @module feature/side-browser/side-browser.js */
const FloriaSideBrowser = (function () {
  'use strict'

  var MAX_URL_LENGTH = 16 * 1024
  var MAX_HISTORY = 100
  var DEFAULT_WIDTH = 460
  var MIN_WIDTH = 320
  var DEFAULT_NS = 'floria-side-browser'
  var WEB_SANDBOX = 'allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox'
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
  var PLUS = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke-width="1" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M8 2V14" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M2 8H14" stroke="currentColor"></path></svg>'
  var PANEL_LEFT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke-width="1" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z" stroke="currentColor"></path><path vector-effect="non-scaling-stroke" d="M5.5 1.5V14.5" stroke="currentColor"></path></svg>'
  var ICONS = {
    back: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.2 5.2 8 10 12.8"/></svg>',
    forward: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.2 10.8 8 6 12.8"/></svg>',
    reload: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.55"/><path d="M13 2.6v3h-3"/></svg>',
    go: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 8h9.2"/><path d="M9.2 4.4 12.8 8l-3.6 3.6"/></svg>',
    external: '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 3.4H3.4v9.2h9.2V9.8"/><path d="M9.4 3.4h3.2v3.2"/><path d="M12.6 3.4 7.6 8.4"/></svg>'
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
    var configPromise = null
    var pages = []
    var tabs = new Map()
    var active = ''
    var open = false
    var suppressed = false
    var destroyed = false
    var tabSeq = 0
    var draftDirty = false
    var chatArea = host.parentElement
    // 宽度不持久化：每次 mount / 每次打开面板都用默认宽，拖拽只影响本次打开。
    function defaultWidth() {
      return Math.max(MIN_WIDTH, Math.min(DEFAULT_WIDTH, Math.round(win.innerWidth * 0.7)))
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
    var addBtn = el('button', 'dsb-addTab', { type: 'button', 'aria-label': '新建浏览器标签', title: '新建浏览器标签' })
    addBtn.innerHTML = PLUS
    var stripFill = el('div', 'dsb-stripFill')
    var stripChrome = el('div', 'dsb-stripChrome')
    var collapseBtn = el('button', 'dsb-iconButton', { type: 'button', 'aria-label': '收起浏览器', title: '收起浏览器' })
    collapseBtn.innerHTML = PANEL_LEFT
    stripChrome.appendChild(collapseBtn)
    strip.appendChild(stripTabs)
    strip.appendChild(addBtn)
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
    start.textContent = '输入 HTTP(S) 地址开始浏览'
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
        kind: 'web',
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
    function canGoBack(tab) { return !!tab && tab.nav.status !== 'unknown' && tab.index > 0 }
    function canGoForward(tab) { return !!tab && tab.nav.status !== 'unknown' && tab.index >= 0 && tab.index < tab.entries.length - 1 }
    function tabLabel(tab) {
      var target = currentTarget(tab)
      return tab.title || (target && target.title) || (tab.kind === 'page' ? '内部页' : '新标签页')
    }

    function snapshot() {
      var tab = activeTab()
      var target = currentTarget(tab)
      return {
        ns: ns,
        open: open,
        width: width,
        status: tab ? tab.nav.status : 'empty',
        url: target ? target.url : '',
        title: tab ? (target ? tabLabel(tab) : tab.title) : '',
        canGoBack: canGoBack(tab),
        canGoForward: canGoForward(tab),
        loading: !!tab && tab.nav.status === 'loading',
        failure: tab && tab.failure ? tab.failure : null,
        loadError: !!tab && tab.loadError,
        historyLength: tab ? tab.entries.length : 0,
        historyIndex: tab ? tab.index : -1,
        active: tab ? tab.id : '',
        page: tab && tab.page ? tab.page : '',
        pages: pages.map(function (p) { return { id: p.id, title: p.title } }),
        tabs: Array.from(tabs.values()).map(function (x) {
          return { id: x.id, title: tabLabel(x), url: currentUrl(x), active: x.id === active }
        })
      }
    }

    // ---------- 布局 ----------
    function applyVisibility() {
      if (destroyed) return
      var show = open && !suppressed
      host.hidden = !show
      if (chatArea) {
        chatArea.classList.toggle('has-browser', show && tabs.size > 0)
        chatArea.style.setProperty('--dsb-width', width + 'px')
      }
      host.style.width = width + 'px'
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
      var list = Array.from(tabs.values())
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
    function syncToolbar() {
      var tab = activeTab()
      var target = currentTarget(tab)
      var unknown = !!tab && tab.nav.status === 'unknown'
      btnBack.disabled = !canGoBack(tab)
      btnForward.disabled = !canGoForward(tab)
      btnReload.disabled = !target
      btnExternal.disabled = !target || unknown || (!!tab && tab.kind === 'page')
      if (!draftDirty) address.value = target ? target.url : ''
      address.classList.toggle('dsb-addressUnknown', unknown)
      addressChanged.hidden = !unknown
      var text = ''
      if (tab && tab.failure) text = REASONS[tab.failure] || '地址无效'
      else if (tab && tab.loadError) text = '页面加载失败（目标站点可能拒绝嵌入或网络不可达）'
      failure.textContent = text
      failure.hidden = text === ''
      content.setAttribute('aria-busy', String(!!tab && tab.nav.status === 'loading'))
      placeholder.hidden = !tab || !!tab.frame
      if (tab && !tab.frame) {
        start.textContent = tab.nav.status === 'loading' ? '正在打开…' : '输入 HTTP(S) 地址开始浏览'
      }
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
      })
      frame.addEventListener('error', function () { handleFailed(tab, revision) })
      tab.cell.appendChild(frame)
      tab.frame = frame
      placeholder.hidden = true
    }

    // ---------- 导航 ----------
    function beginLoad(tab, target) {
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

    function askPage(tab, page, payload) {
      var args = payload && typeof payload === 'object' ? payload : {}
      var cmd = page.openCmd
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
          var pristine = current && current.kind === 'web' && !current.entries.length && current.nav.status === 'empty' && !current.frame && !current.page
          tab = pristine ? current : addTab(false)
          clearPage(tab)
          tab.kind = 'page'
          tab.page = page.id
          tab.pageKey = key
          // 内部页带 name（如代理会话页）时标签先用「<名称>的消息」，iframe 落地后再以 document.title 校正。
          var initialTitle = payload && typeof payload.name === 'string' && payload.name
            ? payload.name + '的消息'
            : page.title
          tab.title = initialTitle
          var target = { url: pageUrl(page, payload), title: initialTitle }
          tab.entries = [target]
          tab.index = 0
          active = tab.id
          beginLoad(tab, target)
        } else {
          active = tab.id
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
      if (!tab) return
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
      // 每次新打开恢复默认大小；拖拽宽度只在本次打开期间有效，不落盘。
      width = defaultWidth()
      if (tabs.size === 0) addTab()
      sync()
    }

    function closePanel() {
      open = false
      sync()
    }

    // ---------- 命令 ----------
    function openTab(url) {
      showPanel()
      if (!url) return snapshot()
      var parsed = parseAddress(url, appOrigin)
      if (!parsed.ok) {
        var current = activeTab()
        if (current) { current.failure = parsed.reason; sync() }
        return { ok: false, error: REASONS[parsed.reason] || '地址无效', reason: parsed.reason }
      }
      var tab = activeTab()
      var pristine = tab && tab.kind === 'web' && !tab.entries.length && tab.nav.status === 'empty' && !tab.frame && !tab.page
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

    function goBack() {
      var tab = activeTab()
      if (!canGoBack(tab)) return snapshot()
      tab.index -= 1
      beginLoad(tab, tab.entries[tab.index])
      return snapshot()
    }

    function goForward() {
      var tab = activeTab()
      if (!canGoForward(tab)) return snapshot()
      tab.index += 1
      beginLoad(tab, tab.entries[tab.index])
      return snapshot()
    }

    function reload() {
      var tab = activeTab()
      var target = currentTarget(tab)
      if (!tab || !target) return snapshot()
      beginLoad(tab, target)
      return snapshot()
    }

    function dispatch(cmd, args) {
      var a = args || {}
      if (cmd === 'open') return Promise.resolve(openTab(a.url))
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
      var tab = tabByWindow(event.source)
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
      }
    }
    win.addEventListener('message', onMessage)

    form.addEventListener('submit', function (event) {
      event.preventDefault()
      loadUrl(address.value)
    })
    address.addEventListener('input', function () { draftDirty = true })
    btnBack.addEventListener('click', function () { goBack() })
    btnForward.addEventListener('click', function () { goForward() })
    btnReload.addEventListener('click', function () { reload() })
    btnExternal.addEventListener('click', function () {
      var tab = activeTab()
      var target = currentTarget(tab)
      if (!tab || !target || tab.kind === 'page' || tab.nav.status === 'unknown') return
      win.open(target.url, '_blank', 'noopener,noreferrer')
    })
    addBtn.addEventListener('click', function (event) { event.stopPropagation(); addTab() })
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
        if (chatArea) chatArea.classList.remove('has-browser')
        host.replaceChildren()
        host.classList.remove('dsb-host')
        host.hidden = true
      }
    }
  }

  return { mount: mount, parseAddress: parseAddress, GLOBE: GLOBE, PANEL_LEFT: PANEL_LEFT, MAX_URL_LENGTH: MAX_URL_LENGTH, MAX_HISTORY: MAX_HISTORY, WEB_SANDBOX: WEB_SANDBOX }
})()
