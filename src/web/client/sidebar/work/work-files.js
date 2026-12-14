// 侧栏（项目选择 / 文件树 / 自动对账 / 数据补齐）与其渲染。（符号经单 IIFE 共享作用域可见）
import { isTempProjLabel, sessionInWork, sessionProjLabel, setNewSessionProject } from '../../core/util.js'
import { bindRowPeek, peekClear, renderRecent } from '../recent.js'
import { cmtInvalidate, cmtLoad } from '../../feature/comment/comment-data.js'
import { refreshSideBrowserHome } from '../../feature/side-browser/side-browser-host.js'
import { loadMgrData } from '../mgr-data.js'
/* @module sidebar/work/work-files.js */

  function hideWkPops() {
    const el = $('wk-new-pop')
    if (el) el.hidden = true
  }

  // ---------- 侧栏文件分区 ----------
  // 项目切换入口已并到左上角顶栏项目选择器（inputbar/commands.js），侧栏只跟随刷新。
  function renderWorkChrome() {
    const ft = $('recent-tab-files')
    if (ft) ft.title = state.workProj ? '文件 · ' + state.workProj : '文件'
    renderProjSeat()
  }

  // 文件分区的唯一渲染出口：HTML 全量算好再比对写入（无变化零写 DOM，保住滚动与展开）。
  function renderFileSection() {
    const body = $('wk-body')
    if (!body) return
    const html = wkBodyHtml()
    if (body.innerHTML === html) return
    expandClear()
    peekClear()
    body.innerHTML = html
    bindRowPeek(body, '.wk-row', { onlyOverflow: true })
    reliftAfterRebuild(body)
  }

  function wkBodyHtml() {
    if (wkLoading) return '<div class="wk-empty">加载中…</div>'
    if (wkErr) return `<div class="wk-empty">${esc(wkErr)}</div>`
    const empty = state.workProj ? '项目内没有可列出的文件' : '工作区根没有可列出的文件'
    if (!wkTree || !wkTree.length) return `<div class="wk-empty">${empty}</div>`
    return wkTreeHtml(wkTree, 0, '') || `<div class="wk-empty">${empty}</div>`
  }

  // 树形结构取自 Uiverse「Super Awesome File Structure」（嵌套 ul/li + 引导线 + 网格行展开）。
  // 侧栏按项目规范不着色、不加卡壳：只移植行高、图标切换与展开动画，颜色走主题变量。
  // From Uiverse.io by ashif_6672 - https://uiverse.io/ashif_6672/nice-warthog-84
  // MIT License, Copyright (c) ashif_6672 (Ashif)
  function wkTreeHtml(nodes, depth, prefix) {
    let h = '<ul class="wk-tree">'
    for (const n of nodes || []) {
      const p = prefix ? `${prefix}/${n.name}` : n.name
      if (n.type === 'dir') {
        const open = wkOpen.has(p)
        h += `<li class="wk-li${open ? ' open' : ''}">`
        h += `<button class="wk-row dir" data-wkdir="${esc(p)}" draggable="true">`
        h += `<span class="wk-chev">${open ? I.dshChevDown : I.dshChevRight}</span>`
        h += `<span class="wk-fic wk-fic-closed">${I.folder}</span><span class="wk-fic wk-fic-open">${I.dshFolder}</span>`
        h += `<span class="wk-name">${esc(n.name)}</span></button>`
        h += '<div class="wk-children"><div class="wk-children-in">'
        if (open) h += wkTreeHtml(n.children, depth + 1, p)
        h += '</div></div></li>'
      } else {
        const on = p === state.workFile ? ' on' : ''
        h += `<li class="wk-li"><button class="wk-row file${on}" data-wkfile="${esc(p)}" draggable="true">`
        h += `<span class="wk-chec"></span><span class="wk-fic">${I.dshFile}</span>`
        h += `<span class="wk-name">${esc(n.name)}</span></button></li>`
      }
    }
    return h + '</ul>'
  }

  // 会话 / 文件 内容区互斥切换（唯一落地口）。
  function applySidebarTab() {
    const files = state.sbTab === 'files'
    $('chat-panel').classList.toggle('sb-files', files)
    $('recent-tab-chats')?.classList.toggle('on', !files)
    $('recent-tab-files')?.classList.toggle('on', files)
    const plus = $('recent-plus')
    if (plus) plus.title = files ? '新建文件/文件夹' : '新建对话'
    if (!files) {
      const pop = $('wk-new-pop')
      if (pop) pop.hidden = true
    }
  }

  // ---------- 数据 ----------
  // 就地摘掉一个条目（删除增量更新的渲染源）。
  function wkTreeRemove(p) {
    if (!wkTree) return
    const parts = p.split('/')
    const walk = (nodes, i) => {
      if (!Array.isArray(nodes)) return
      const idx = nodes.findIndex((n) => n.name === parts[i])
      if (idx < 0) return
      if (i === parts.length - 1) nodes.splice(idx, 1)
      else walk(nodes[idx] && nodes[idx].children, i + 1)
    }
    walk(wkTree, 0)
  }
  // 拖拽移动：POST /gateway/file/move 成功后把内存里的路径引用改指新址。
  async function wkTreeMove(from, dir) {
    if (needToken()) return
    const res = await fetch(apiUrl('/gateway/file/move'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: state.workProj, path: from, dir }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.error) { toast(data.error || `移动失败（${res.status}）`); return }
    const to = dir ? `${dir}/${from.split('/').pop()}` : from.split('/').pop()
    const remap = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p)
    if (state.workFile) state.workFile = remap(state.workFile)
    state.wkFiles = (state.wkFiles || []).map(remap)
    for (const k of [...wkOpen]) {
      const np = remap(k)
      if (np !== k) { wkOpen.delete(k); wkOpen.add(np) }
    }
    wkTreeRemove(from)
    renderEditor()
    applyPanes()
    loadProjectTree(state.workProj, true)
    toast('已移动到 ' + (dir || '项目根'))
  }
  // silent = 自动对账调用：不置加载态、失败保留旧树。
  async function loadProjectTree(label, silent) {
    if (needToken()) return
    if (!silent) {
      wkLoading = true
      wkErr = ''
      wkTree = null
      renderFileSection()
    }
    try {
      // 空 label = 全局（工作区根），网关按全局项目列根文件树。
      const q = label ? '?label=' + encodeURIComponent(label) : ''
      const res = await fetch(apiUrl('/gateway/project' + q))
      const data = await res.json()
      if (!res.ok || data.error) throw new Error(data.error || '加载失败')
      wkTree = Array.isArray(data.files) ? data.files : []
    } catch (e) {
      if (silent) return
      wkErr = e.message || String(e)
    } finally {
      if (!silent) wkLoading = false
    }
    renderFileSection()
  }

  // 切项目后联动：侧边浏览器起始页磁贴跟随；插件管理页在场时按新项目重拉清单。
  function syncProjectSurfaces() {
    refreshSideBrowserHome()
    if (state.mgr === 'plugins') loadMgrData(true)
  }

  // 切项目（navigate = true：回该项目上次会话或首页；false：只换状态与侧栏，不导航）。
  async function selectProject(label, opts) {
    const nav = !opts || opts.navigate !== false
    hideWkPops()
    label = label || '' // '' = 全局（默认）：不属任何项目，新会话落全局根
    if (label === state.workProj) {
      renderWorkChrome()
      applySidebarTab()
      if (nav) {
        const slot = state.workSlots[label]
        navigate(slot && slot.activeChat ? '#/' + encodeURIComponent(slot.activeChat) : '#/')
      }
      return
    }
    if (wkEdDirty) await wkEdFlush()
    const target = switchWorkProject(label)
    setNewSessionProject(label)
    wkOpen.clear()
    renderWorkChrome()
    renderFileSection()
    applySidebarTab()
    applyPanes()
    syncProjectSurfaces()
    renderRecent() // 只换项目不导航时（点行内项目标签 / 底栏选择）也要即时重筛会话列表
    if (nav) navigate(target ? '#/' + encodeURIComponent(target) : '#/')
    renderEditor()
    hydrateExtCards(label)
    cmtInvalidate()
    cmtLoad(label)
    await loadProjectTree(label)
  }

  // 底栏项目选择器入口：只换当前项目与侧栏，不导航。
  function setCurrentProject(label) {
    return selectProject(label || '', { navigate: false })
  }

  // 目录定位（@ 目录 chip 的跳转落点，经 work 卡 reveal 命令调用）：逐段展开祖先、渲染文件分区并定位行。
  async function revealWorkDir(rel) {
    const label = state.workProj
    if (!label) throw new Error('没有当前项目')
    const dir = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    if (!wkTree) await loadProjectTree(label, true)
    if (!wkTree) throw new Error('文件树尚未加载')
    if (dir) {
      const parts = dir.split('/')
      let nodes = wkTree
      let prefix = ''
      for (const seg of parts) {
        const hit = (nodes || []).find((n) => n && n.type === 'dir' && n.name === seg)
        if (!hit) throw new Error('目录不在项目树中：' + dir)
        prefix = prefix ? prefix + '/' + seg : seg
        wkOpen.add(prefix)
        nodes = hit.children
      }
    } else {
      wkOpen.clear()
    }
    state.sbTab = 'files'
    applySidebarTab()
    renderFileSection()
    const body = $('wk-body')
    let row = null
    if (body) {
      for (const el of body.querySelectorAll('[data-wkdir]')) {
        if (el.dataset.wkdir === dir) { row = el; break }
      }
    }
    if (row) {
      row.scrollIntoView({ block: 'center' })
      row.classList.add('wk-hit')
      setTimeout(() => { if (row.isConnected) row.classList.remove('wk-hit') }, 1400)
    }
    return { path: dir, found: !!row }
  }

  // silent = 自动对账：不收起浮层、不动滚动位置、失败静默。
  async function refreshWork(silent) {
    if (!silent) hideWkPops()
    const body = $('wk-body')
    const sc = body ? body.scrollTop : 0
    try { await loadSessions() } catch { /* 列表刷新失败不阻断文件树刷新 */ }
    renderWorkChrome()
    renderTopbar()
    await loadProjectTree(state.workProj, silent)
    if (body && sc && body.scrollTop !== sc) body.scrollTop = sc
    // 会话列表刷新会清掉行延展层（peekClear）；文件树本步未重渲时按光标落点补回。
    if (body && state.sbTab === 'files') reliftAfterRebuild(body)
  }

  // ---------- 自动刷新 ----------
  const WK_AUTO_MS = 5000
  let wkAutoT = 0
  function startWorkAuto() {
    if (!wkAutoT) wkAutoT = setInterval(workAutoTick, WK_AUTO_MS)
  }
  function stopWorkAuto() {
    if (wkAutoT) {
      clearInterval(wkAutoT)
      wkAutoT = 0
    }
  }
  async function workAutoTick() {
    if (document.visibilityState !== 'visible' || needToken()) return
    await refreshWork(true)
  }

  async function ensureProjectList() {
    if (state.projects.length) return
    try { await loadSessions() } catch { /* 静默：下拉以空态呈现 */ }
  }

  // 数据补齐（启动 / 门后补拉 / 恢复持久化状态三处共用一条路径）。
  async function ensureWork() {
    renderWorkChrome()
    renderFileSection()
    applySidebarTab()
    if (!wkEdMountMatches()) renderEditor()
    await ensureProjectList()
    renderWorkChrome()
    if (!wkTree && !wkLoading && !wkErr) await loadProjectTree(state.workProj)
    cmtLoad(state.workProj)
    applyPanes()
  }
