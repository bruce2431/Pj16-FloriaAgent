// 新建会话下栏（2026-12-05，用户参考 ChatGPT Work）：输入卡下方三个入口——
// 选择项目 / 文件 / 插件。会话态隐藏（#input-wrap.docked），只在 #empty-hint 空态出现。
// 本阶段只读渲染：项目选择复用 state.newProject 语义；文件列历史 .claude/file-cache
// （GET /gateway/fs 只读列举，字节走 /gateway/file-cache/<会话>/<名>?sid=）；
// 插件按目录 .disabled 标记（/gateway/plugins 的 en 字段）分「已启用」与「连接插件」两栏。
// 不接挂载、启停、新建项目等动作，点击项仅渲染。
import { I } from '../core/icons.js'
import { apiUrl } from '../engine/gateway.js'
import { state, ALL } from '../engine/state.js'
import { esc, toast, newSessionProject } from '../core/util.js'
import { loadMgrData, loadProjectPlugins } from '../sidebar/mgr-data.js'
/* @module inputbar/hero-bar.js */

  const heroBar = $('hero-bar')
  const HERO_TABS = [...heroBar.querySelectorAll('[data-hb]')]
  const projTab = HERO_TABS.find((b) => b.dataset.hb === 'project')

  // work 模式判据取 state.sbMode（不能看输入栏父节点：work 空态/未开文件时 #input-wrap 仍停在
  // 空态台面 stage，不在 #work-editor 内，按父节点判会把工作项目误当 chat 目标项目）。
  function inWorkMode() {
    return state.sbMode === 'work'
  }

  // 项目 tab 字样 = 当前目标项目；chat = state.newProject，work = state.workProj；
  // 未选（全局）回「选择项目」。state.newProject 有多处写入方（本弹层 / 侧栏项目 + /
  // 发送消费），故除主动调用外，点击后补一次同步。
  function refreshHeroProject() {
    if (!projTab) return
    const work = inWorkMode()
    const label = work ? state.workProj || '' : state.newProject || ''
    const txt = projTab.querySelector('.hb-txt')
    const next = label || '选择项目'
    if (txt && txt.textContent !== next) txt.textContent = next
    projTab.title = work && label ? label + '（工作项目，在侧栏切换）' : next
    projTab.classList.toggle('has-proj', !!label)
    projTab.classList.toggle('is-work', work)
  }

  // 弹层（挂 body + fixed 定位：输入卡内 overflow 会裁切；锚点取 tab 矩形）。
  const heroPop = document.createElement('div')
  heroPop.className = 'hb-pop'
  heroPop.hidden = true
  document.body.appendChild(heroPop)
  const heroSub = document.createElement('div')
  heroSub.className = 'hb-pop hb-sub'
  heroSub.hidden = true
  document.body.appendChild(heroSub)
  let heroFor = ''
  let heroAnchor = null

  // ---------- 工具 ----------
  function closeHeroPop() {
    if (!heroPop.hidden) heroPop.hidden = true
    if (!heroSub.hidden) heroSub.hidden = true
    heroFor = ''
    heroAnchor = null
    HERO_TABS.forEach((b) => b.classList.remove('on'))
  }

  function placeHeroPop(anchor) {
    heroPop.hidden = false
    const r = anchor.getBoundingClientRect()
    const w = Math.min(360, window.innerWidth - 16)
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8))
    const room = window.innerHeight - r.bottom - 12
    const h = Math.max(220, Math.min(460, room))
    heroPop.style.width = w + 'px'
    heroPop.style.left = left + 'px'
    heroPop.style.top = r.bottom + 8 + 'px'
    heroPop.style.maxHeight = h + 'px'
    // 侧栏（连接插件）贴主弹层右侧；右侧放不下就翻到左侧。
    if (!heroSub.hidden) {
      const pr = heroPop.getBoundingClientRect()
      const sw = heroSub.offsetWidth || 300
      const sx = pr.right + 8 + sw > window.innerWidth - 8 ? Math.max(8, pr.left - sw - 8) : pr.right + 8
      heroSub.style.left = sx + 'px'
      heroSub.style.top = pr.top + 'px'
      heroSub.style.maxHeight = Math.max(200, Math.min(420, window.innerHeight - pr.top - 12)) + 'px'
    }
  }

  function fmtTime(ms) {
    const d = new Date(Number(ms) || 0)
    if (isNaN(d.getTime())) return ''
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`
  }

  // ---------- 项目 ----------
  // 排序与底栏项目选择器同口径：按项目最近会话时间降序，无会话的排末尾。
  function projectLatestAt() {
    const at = new Map()
    for (const s of ALL) {
      const label = s.projectLabel
      if (!label) continue
      const t = s.updatedAt || s.createdAt || 0
      if (!(at.get(label) >= t)) at.set(label, t)
    }
    return at
  }

  function projectGroups() {
    const at = projectLatestAt()
    return (state.projects || [])
      .filter((g) => g && g.label && g.scope === 'project')
      .sort((a, b) => (at.get(b.label) || 0) - (at.get(a.label) || 0))
  }

  function projectRowHtml(label, text) {
    const on = (newSessionProject() || '') === label
    return (
      '<button type="button" class="hb-row" data-pk="' + esc(label) + '" title="' + esc(text) + '">' +
      '<span class="hb-row-ico">' + I.dshFolder + '</span>' +
      '<span class="hb-name">' + esc(text) + '</span>' +
      (on ? '<span class="hb-check">' + I.dshCheck + '</span>' : '') +
      '</button>'
    )
  }

  function openProjectPop(anchor) {
    heroPop.innerHTML =
      '<div class="hb-search"><span class="hb-search-ico">' + I.mag + '</span>' +
      '<input class="hb-search-inp" type="text" placeholder="搜索项目" aria-label="搜索项目"></div>' +
      '<button type="button" class="hb-row hb-newproj">' +
      '<span class="hb-row-ico hb-newico">' + I.dshFolder + '</span><span class="hb-name">新建项目</span></button>' +
      '<div class="hb-list"></div>'
    const list = heroPop.querySelector('.hb-list')
    const draw = (q) => {
      const kw = String(q || '').trim().toLowerCase()
      const rows = [projectRowHtml('', '全局（默认）')]
      for (const g of projectGroups()) {
        if (kw && !g.label.toLowerCase().includes(kw)) continue
        rows.push(projectRowHtml(g.label, g.label))
      }
      list.innerHTML = rows.length > 1 || !kw ? rows.join('') : '<div class="hb-empty">未发现项目</div>'
    }
    draw('')
    const inp = heroPop.querySelector('.hb-search-inp')
    inp.addEventListener('input', () => draw(inp.value))
    heroPop.querySelector('.hb-newproj').addEventListener('click', () => toast('只读预览：新建项目暂不可用'))
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pk]')
      if (!b) return
      state.newProject = b.dataset.pk || null
      refreshHeroProject()
      closeHeroPop()
    })
    inp.focus()
  }

  // ---------- 文件（历史 file-cache） ----------
  // 数据：.claude/file-cache/<会话 uuid>/<文件>。只列图片（列表缩略图 + 网格图墙都靠它）。
  const IMG_RE = /\.(png|jpe?g|webp|gif)$/i
  let libCache = { at: 0, items: [] }

  async function loadLibrary(force) {
    if (!force && libCache.items.length && Date.now() - libCache.at < 60000) return libCache.items
    const base = '.claude/file-cache'
    const res = await fetch(apiUrl('/gateway/fs?path=' + encodeURIComponent(base)))
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !Array.isArray(data.entries)) throw new Error((data && data.error) || '读取资料库失败')
    const dirs = data.entries
      .filter((e) => e && e.type === 'dir' && e.name && e.name !== '_pending')
      .sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
      .slice(0, 24)
    const items = []
    for (const d of dirs) {
      try {
        const r = await fetch(apiUrl('/gateway/fs?path=' + encodeURIComponent(base + '/' + d.name)))
        const dd = await r.json().catch(() => ({}))
        if (!r.ok || !Array.isArray(dd.entries)) continue
        for (const f of dd.entries) {
          if (!f || f.type !== 'file' || !f.name || !IMG_RE.test(f.name)) continue
          items.push({
            name: f.name,
            session: d.name,
            mtime: f.mtime || d.mtime || 0,
            // 文件字节接口按 sid 解会话启动根；目录名即会话 uuid，可直接当 sid。
            url: apiUrl('/gateway/file-cache/' + encodeURIComponent(d.name) + '/' + encodeURIComponent(f.name) + '?sid=' + encodeURIComponent(d.name)),
          })
        }
      } catch { /* 单目录失败跳过 */ }
    }
    items.sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
    libCache = { at: Date.now(), items }
    return items
  }

  function fileRowHtml(f) {
    return (
      '<button type="button" class="hb-row hb-file">' +
      '<img class="hb-thumb" src="' + esc(f.url) + '" alt="" loading="lazy">' +
      '<span class="hb-name">' + esc(f.name) + '</span>' +
      '</button>'
    )
  }

  function openFilesPop(anchor) {
    heroPop.innerHTML =
      '<div class="hb-search"><span class="hb-search-ico">' + I.mag + '</span>' +
      '<input class="hb-search-inp" type="text" placeholder="搜索资料库中的文件…" aria-label="搜索资料库中的文件"></div>' +
      '<div class="hb-list"><div class="hb-empty">加载中…</div></div>' +
      '<button type="button" class="hb-foot" data-lib-open>' +
      '<span class="hb-foot-ico">' + I.dshBook + '</span><span class="hb-name">浏览全部</span>' +
      '<span class="hb-foot-arrow">' + I.dshExplorer + '</span></button>'
    const list = heroPop.querySelector('.hb-list')
    const inp = heroPop.querySelector('.hb-search-inp')
    let items = []
    const draw = (q) => {
      const kw = String(q || '').trim().toLowerCase()
      const rows = items.filter((f) => !kw || f.name.toLowerCase().includes(kw))
      list.innerHTML = rows.length
        ? rows.slice(0, 20).map(fileRowHtml).join('')
        : '<div class="hb-empty">' + (items.length ? '未找到匹配文件' : '资料库暂无图片') + '</div>'
    }
    loadLibrary(false)
      .then((list0) => { items = list0; draw(inp.value) })
      .catch((e) => { list.innerHTML = '<div class="hb-empty">' + esc(e && e.message || e) + '</div>' })
    inp.addEventListener('input', () => draw(inp.value))
    heroPop.querySelector('[data-lib-open]').addEventListener('click', () => { closeHeroPop(); openLibModal() })
    inp.focus()
  }

  // 资料库模态（「浏览全部」）：列表 / 网格两种视图，只读渲染。
  let libModal = null
  let libView = 'list'

  function ensureLibModal() {
    if (libModal) return libModal
    libModal = document.createElement('div')
    libModal.className = 'lib-modal'
    libModal.hidden = true
    libModal.innerHTML =
      '<div class="lib-mask"></div>' +
      '<div class="lib-dialog" role="dialog" aria-modal="true" aria-label="从资料库添加">' +
      '<div class="lib-head"><h2>从资料库添加</h2>' +
      '<button type="button" class="lib-close" aria-label="关闭">' + I.dshClose + '</button></div>' +
      '<div class="lib-tools"><div class="hb-search">' +
      '<span class="hb-search-ico">' + I.mag + '</span>' +
      '<input class="hb-search-inp lib-search-inp" type="text" placeholder="搜索资料库" aria-label="搜索资料库"></div>' +
      '<button type="button" class="lib-view" title="切换视图" aria-label="切换视图"></button></div>' +
      '<div class="lib-body"></div>' +
      '</div>'
    document.body.appendChild(libModal)
    libModal.querySelector('.lib-mask').addEventListener('click', closeLibModal)
    libModal.querySelector('.lib-close').addEventListener('click', closeLibModal)
    libModal.querySelector('.lib-view').addEventListener('click', () => {
      libView = libView === 'grid' ? 'list' : 'grid'
      renderLibBody()
    })
    libModal.querySelector('.lib-search-inp').addEventListener('input', renderLibBody)
    return libModal
  }

  function closeLibModal() {
    if (!libModal || libModal.hidden) return
    libModal.hidden = true
  }

  function libTileHtml(f) {
    return '<figure class="lib-tile"><img src="' + esc(f.url) + '" alt="' + esc(f.name) + '" loading="lazy"></figure>'
  }

  function libGridHtml(items) {
    return items.length ? '<div class="lib-grid">' + items.map(libTileHtml).join('') + '</div>'
      : '<div class="hb-empty">资料库暂无图片</div>'
  }

  function libListHtml(items) {
    if (!items.length) return '<div class="hb-empty">资料库暂无图片</div>'
    return '<div class="lib-list">' + items.map((f) =>
      '<div class="lib-row"><img class="lib-thumb" src="' + esc(f.url) + '" alt="" loading="lazy">' +
      '<div class="lib-meta"><div class="lib-name">' + esc(f.name) + '</div>' +
      '<div class="lib-date">' + esc(fmtTime(f.mtime)) + '</div></div></div>').join('') + '</div>'
  }

  let libItems = []

  function renderLibBody() {
    if (!libModal) return
    const inp = libModal.querySelector('.lib-search-inp')
    const kw = String((inp && inp.value) || '').trim().toLowerCase()
    const items = libItems.filter((f) => !kw || f.name.toLowerCase().includes(kw))
    const body = libModal.querySelector('.lib-body')
    body.className = 'lib-body ' + (libView === 'grid' ? 'is-grid' : 'is-list')
    body.innerHTML = libView === 'grid' ? libGridHtml(items) : libListHtml(items)
    const vbtn = libModal.querySelector('.lib-view')
    vbtn.innerHTML = libView === 'grid' ? I.toggle : I.dshFile
    vbtn.setAttribute('aria-pressed', libView === 'grid' ? 'true' : 'false')
  }

  function openLibModal() {
    ensureLibModal()
    libModal.hidden = false
    const body = libModal.querySelector('.lib-body')
    body.innerHTML = '<div class="hb-empty">加载中…</div>'
    const inp = libModal.querySelector('.lib-search-inp')
    inp.value = ''
    libItems = []
    loadLibrary(false)
      .then((items) => { libItems = items; renderLibBody() })
      .catch((e) => { body.innerHTML = '<div class="hb-empty">' + esc(e && e.message || e) + '</div>' })
    inp.focus()
  }

  // ---------- 插件 ----------
  const PLUGIN_ICON = { github: I.github }
  let pluginCache = { at: 0, items: [] }

  function pluginIcon(name) {
    return PLUGIN_ICON[String(name || '').toLowerCase()] || I.dshPlugin
  }

  async function loadPluginItems(force) {
    if (!force && pluginCache.items.length && Date.now() - pluginCache.at < 30000) return pluginCache.items
    const label = newSessionProject() || ''
    const out = []
    const seen = new Set()
    const push = (x, scope) => {
      const n = x && (x.n || x.k)
      if (typeof n !== 'string' || !n || seen.has(n)) return
      seen.add(n)
      out.push({ name: n, desc: x.d || '', enabled: x.en !== 0, scope })
    }
    try {
      const proj = label ? await loadProjectPlugins(label) : { plugins: [] }
      for (const x of proj.plugins || []) push(x, 'project')
    } catch { /* 项目清单失败不影响全局清单 */ }
    const m = await loadMgrData()
    const per = (m && m.plugins && m.plugins.personal) || []
    for (const x of per) push(x, 'global')
    pluginCache = { at: Date.now(), items: out }
    return out
  }

  function pluginRowHtml(p, withPlus) {
    return (
      '<button type="button" class="hb-row hb-plugin"' + (withPlus ? ' aria-disabled="true"' : '') + '>' +
      '<span class="hb-row-ico">' + pluginIcon(p.name) + '</span>' +
      '<span class="hb-name">' + esc(p.name) + '</span>' +
      (withPlus ? '<span class="hb-plus">' + I.dshPlus + '</span>' : '') +
      '</button>'
    )
  }

  function openPluginsPop(anchor) {
    heroPop.innerHTML =
      '<div class="hb-search"><span class="hb-search-ico">' + I.mag + '</span>' +
      '<input class="hb-search-inp" type="text" placeholder="搜索插件…" aria-label="搜索插件"></div>' +
      '<div class="hb-list"><div class="hb-empty">加载中…</div></div>' +
      '<button type="button" class="hb-foot" data-plug-connect>' +
      '<span class="hb-foot-ico">' + I.dshPlugin + '</span><span class="hb-name">连接插件</span>' +
      '<span class="hb-foot-arrow">' + I.dshChevRight + '</span></button>'
    const list = heroPop.querySelector('.hb-list')
    const inp = heroPop.querySelector('.hb-search-inp')
    let items = []
    const draw = (q) => {
      const kw = String(q || '').trim().toLowerCase()
      const on = items.filter((p) => p.enabled && (!kw || p.name.toLowerCase().includes(kw)))
      list.innerHTML = on.length ? on.map((p) => pluginRowHtml(p, false)).join('') : '<div class="hb-empty">暂无已启用插件</div>'
    }
    loadPluginItems(false)
      .then((all) => { items = all; draw(inp.value) })
      .catch((e) => { list.innerHTML = '<div class="hb-empty">' + esc(e && e.message || e) + '</div>' })
    inp.addEventListener('input', () => draw(inp.value))
    heroPop.querySelector('[data-plug-connect]').addEventListener('click', (e) => {
      e.stopPropagation()
      openConnectFlyout(items)
    })
    inp.focus()
  }

  // 连接插件 = 目录 .disabled 的未启用项（只读展示，+ 不落盘）。
  function openConnectFlyout(items) {
    const off = (items || []).filter((p) => !p.enabled)
    heroSub.hidden = false
    heroSub.innerHTML =
      '<div class="hb-list hb-sub-list">' +
      (off.length ? off.map((p) => pluginRowHtml(p, true)).join('') : '<div class="hb-empty">没有未启用的插件</div>') +
      '</div>' +
      '<button type="button" class="hb-foot hb-sub-foot" data-plug-all>' +
      '<span class="hb-name">浏览所有插件</span><span class="hb-foot-arrow">' + I.dshExplorer + '</span></button>'
    heroSub.querySelector('[data-plug-all]').addEventListener('click', () => toast('只读预览：插件清单暂不可用'))
    placeHeroPop(heroAnchor)
  }

  // ---------- 弹层开合 ----------
  function openHero(kind, anchor) {
    // work 模式项目只读：工作项目只能从侧栏切换，此处不弹选择列表。
    if (kind === 'project' && inWorkMode()) { refreshHeroProject(); toast('工作项目请在侧栏切换'); return }
    if (heroFor === kind && !heroPop.hidden) { closeHeroPop(); return }
    closeHeroPop()
    heroFor = kind
    heroAnchor = anchor
    anchor.classList.add('on')
    if (kind === 'project') { refreshHeroProject(); openProjectPop(anchor) }
    else if (kind === 'files') openFilesPop(anchor)
    else openPluginsPop(anchor)
    placeHeroPop(anchor)
  }

  function initHeroBar() {
    if (!heroBar) return
    refreshHeroProject()
    const ico = { project: I.dshFolder, files: I.dshBook, plugins: I.dshPlugin }
    for (const b of HERO_TABS) {
      const k = b.dataset.hb
      b.querySelector('.hb-ico').innerHTML = ico[k] || ''
      b.addEventListener('click', (e) => {
        e.stopPropagation()
        openHero(k, b)
      })
    }
    // 侧栏项目「+」、新建会话「笔」等其它写入 state.newProject 的入口：点击落定后补同步一次。
    document.addEventListener('click', () => { setTimeout(refreshHeroProject, 0) }, true)
    document.addEventListener('pointerdown', (e) => {
      if (heroPop.hidden) return
      const t = e.target
      if (heroPop.contains(t) || heroSub.contains(t)) return
      if (t && t.closest && t.closest('#hero-bar')) return
      if (libModal && !libModal.hidden && libModal.contains(t)) return
      closeHeroPop()
    }, true)
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      if (libModal && !libModal.hidden) closeLibModal()
      else closeHeroPop()
    })
    window.addEventListener('hashchange', () => { closeHeroPop(); closeLibModal() })
  }

export { initHeroBar }
