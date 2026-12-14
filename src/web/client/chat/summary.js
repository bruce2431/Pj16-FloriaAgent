// 会话摘要（2026-11-28；2026-12-04 改为卡内右窗）：顶栏圆钮「摘要」，面板在 #session-card 内、
// 与 #chat-scroll 同级（见 index.html）。展开时给 #chat-area 加 .has-summary，滚动层右缩让位，
// 消息、.pin-stage 与底栏按同一 --summary-w 同步重排（强绑定，切换时禁用底栏过渡）。无拖拽、无分隔线。
// 侧边浏览器开启（.has-browser）时改为悬浮覆盖：不右缩消息流与底栏，不参与滚动锚定（CSS 放宽 + 本文件跳过）。
// 开合常驻：只有再点圆钮才收起，点外部 / Esc 不收；状态存 localStorage，换会话与刷新后保持。
// 数据 = CLI files-state 快照（参考文件 / 新建文件 / 子代理 / 组员 / 后台任务 / 本回合插件技能名；网关只做传输，
// 见 gatewayFilesSnapshot.ts）。有快照即出现，「新建文件」「插件」两组常驻；work 模式与 token 门隐藏（CSS 门）。
// 「网页」组（2026-12-14）：自动列当前项目预览页（预览卡 + 项目主页，同起始页磁贴口径），点击在侧边浏览器打开。
// 每组可折叠（2026-12-14）：标题左侧箭头 + 网格展开，仿侧栏文件树；默认展开，按会话 + 组名记 localStorage。
// 文件行 = 子代理同款 tab（路径 + 行尾计数，浅灰字）；新建行不带类型标签，参考文件行保留类型标签。只渲染 md 链接之外的文本。
// 子代理行点击 → 侧边浏览器内部页 subagent（只读转录，主对话不变）。
// 新建文件行点击 → 侧边浏览器内部页 edit（文件预览/本轮 diff，同文件链接口径）。
// 插件组（2026-12-05）：清单由「插件」标题右侧 + 浮窗点选加入（按会话存 localStorage）；发送每条消息时
// 随 send 帧带外下行（plugins 字段）→ CLI 走与 @ 点名同一登记链（utils/plugins/turnPlugins.ts），清单内的插件每回合热启用。
// 行右侧 × 只从清单移除，不改磁盘启停态。
import { cardBus } from '../engine/card-bus.js'
import { apiUrl } from '../engine/gateway.js'
import { state, messagesEl, chatArea } from '../engine/state.js'
import { findSession } from '../engine/sessions.js'
import { I } from '../core/icons.js'
import { sessionProjLabel, toast } from '../core/util.js'
import { popLayer } from '../core/pop-layer.js'
import { ensureProjectCatalog, loadGlobalMgrData } from '../sidebar/mgr-data.js'
import { openRenameDialog } from '../sidebar/recent.js'
import { projectPreviewLinks } from '../feature/side-browser/side-browser-host.js'
import { stageSync } from './stage.js'
/* @module chat/summary.js */
  const summaryRoot = $('summary-root')
  const summaryBtn = $('summary-btn')
  const summaryPop = $('summary-pop')
  const chatScroll = $('chat-scroll')
  let summaryAnimRaf = 0
  let summaryCloseTimer = 0

  // 常驻开合状态：只有圆钮切换会改写；换会话 / 刷新沿用上次。
  const SUMMARY_OPEN_KEY = 'floria.summary.open'
  let summaryWanted = false
  try { summaryWanted = localStorage.getItem(SUMMARY_OPEN_KEY) === '1' } catch { /* 私密模式忽略 */ }

  // ---------- 摘要分组折叠（默认展开，按会话 + 组名记忆）----------
  // { [sessionHash]: { [组名]: true } }；只记已收起项，缺省即展开。
  const SUMMARY_FOLD_KEY = 'floria.summary.fold'
  let summaryWeb = { label: '', sig: '', links: [] }

  function readAllSummaryFold() {
    try {
      const all = JSON.parse(localStorage.getItem(SUMMARY_FOLD_KEY) || '{}')
      return all && typeof all === 'object' && !Array.isArray(all) ? all : {}
    } catch { return {} }
  }

  function isSummaryGroupCollapsed(hash, group) {
    const per = hash ? readAllSummaryFold()[hash] : null
    return !!(per && typeof per === 'object' && per[group] === true)
  }

  function setSummaryGroupCollapsed(hash, group, collapsed) {
    if (!hash) return
    const all = readAllSummaryFold()
    const cur = all[hash] && typeof all[hash] === 'object' && !Array.isArray(all[hash]) ? all[hash] : {}
    if (collapsed) cur[group] = true
    else delete cur[group]
    if (Object.keys(cur).length) all[hash] = cur
    else delete all[hash]
    try { localStorage.setItem(SUMMARY_FOLD_KEY, JSON.stringify(all)) } catch { /* 私密模式忽略 */ }
  }

  // ---------- 摘要插件清单（按会话，2026-12-05）----------
  // { [sessionHash]: [{n,k,l}] }；n = 名称，k = 'plugin'|'skill'（插件信息页用），l = 项目 label（'' = 全局）。
  // + 浮窗点选加入，× 移除；发送时 summaryPluginNames 随 send 帧带外下行，与 @ 点名同一条热启用链，不进正文。
  const SUMMARY_PLUGINS_KEY = 'floria.summary.plugins'
  let lastSummaryFs = null
  let lastSummaryHash = ''

  function readAllSummaryPlugins() {
    try {
      const all = JSON.parse(localStorage.getItem(SUMMARY_PLUGINS_KEY) || '{}')
      return all && typeof all === 'object' && !Array.isArray(all) ? all : {}
    } catch { return {} }
  }

  function readSummaryPlugins(hash) {
    if (!hash) return []
    const list = readAllSummaryPlugins()[hash]
    if (!Array.isArray(list)) return []
    return list.filter((e) => e && typeof e.n === 'string' && e.n).map((e) => ({
      n: e.n,
      k: e.k === 'skill' ? 'skill' : 'plugin',
      l: typeof e.l === 'string' ? e.l : '',
    }))
  }

  function writeSummaryPlugins(hash, list) {
    if (!hash) return
    const all = readAllSummaryPlugins()
    if (list.length) all[hash] = list
    else delete all[hash]
    try { localStorage.setItem(SUMMARY_PLUGINS_KEY, JSON.stringify(all)) } catch { /* 私密模式忽略 */ }
  }

  function addSummaryPlugin(hash, entry) {
    const list = readSummaryPlugins(hash)
    if (!list.some((e) => e.n === entry.n)) list.push(entry)
    writeSummaryPlugins(hash, list)
  }

  function removeSummaryPlugin(hash, name) {
    writeSummaryPlugins(hash, readSummaryPlugins(hash).filter((e) => e.n !== name))
  }

  // 发送侧清单：带外下行（send 帧的 plugins 字段），不拼进正文；CLI 走与 @ 点名同一登记函数。
  function summaryPluginNames(hash) {
    return readSummaryPlugins(hash)
      .map((e) => e.n)
      .filter((n) => !/[\n\]]/.test(n))
  }

  summaryBtn.innerHTML = I.dshPlan
  summaryBtn.addEventListener('click', () => {
    if (summaryRoot.hidden) return
    summaryWanted = summaryPop.hidden
    try { localStorage.setItem(SUMMARY_OPEN_KEY, summaryWanted ? '1' : '0') } catch { /* ignore */ }
    if (summaryWanted) openSummary()
    else closeSummary()
  })

  // 开合会改滚动层宽度 → 消息折行高度整体变化。贴底时保持贴底；否则以首个可见消息为锚，
  // 开合前后校正 scrollTop，保持阅读位置。最后 stageSync 按新几何重算占位层（若在场）。
  function withScrollAnchor(mutate) {
    // 侧边浏览器开启：摘要为覆盖层，消息流宽度不变 → 直接开合，不做锚定与逐帧校正。
    if (chatArea.classList.contains('has-browser')) { mutate(); return }
    const sc = chatScroll
    if (!sc) { mutate(); return }
    const atBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 8
    const r0 = sc.getBoundingClientRect()
    let anchor = null
    let anchorTop = 0
    for (const child of messagesEl.children) {
      const r = child.getBoundingClientRect()
      if (r.bottom > r0.top + 1) { anchor = child; anchorTop = r.top - r0.top; break }
    }
    // 消息流宽度与底栏位宽同步做 0.32s 过渡；宽度连续变化期间逐帧校正滚动位置
    // （读位保持 / 贴底保持），收尾后清标记并按最终几何重算占位层。
    const prevBehavior = sc.style.scrollBehavior === 'auto' ? '' : sc.style.scrollBehavior
    sc.style.scrollBehavior = 'auto'
    chatArea.classList.add('summary-anim')
    mutate()
    fixScroll()
    cancelAnimationFrame(summaryAnimRaf)
    const deadline = performance.now() + 360
    const step = () => {
      fixScroll()
      if (performance.now() < deadline) summaryAnimRaf = requestAnimationFrame(step)
      else {
        chatArea.classList.remove('summary-anim')
        sc.style.scrollBehavior = prevBehavior
        stageSync()
      }
    }
    summaryAnimRaf = requestAnimationFrame(step)
    stageSync()

    function fixScroll() {
      if (atBottom) sc.scrollTop = sc.scrollHeight
      else if (anchor && anchor.isConnected) {
        const top = anchor.getBoundingClientRect().top - sc.getBoundingClientRect().top
        sc.scrollTop += top - anchorTop
      }
    }
  }

  function openSummary() {
    // 退场动画途中再开：撤掉离场类，面板保持在场。
    clearTimeout(summaryCloseTimer)
    summaryPop.classList.remove('summary-closing')
    withScrollAnchor(() => {
      summaryPop.hidden = false
      chatArea.classList.add('has-summary')
      summaryBtn.setAttribute('aria-expanded', 'true')
    })
  }

  // 退场：先播滑出动画（.summary-closing），消息流同时恢复宽度；动画结束再 hidden。
  function closeSummary() {
    closeAddPop()
    if (summaryPop.hidden) {
      summaryBtn.setAttribute('aria-expanded', 'false')
      return
    }
    withScrollAnchor(() => {
      chatArea.classList.remove('has-summary')
      summaryBtn.setAttribute('aria-expanded', 'false')
      summaryPop.classList.add('summary-closing')
      clearTimeout(summaryCloseTimer)
      summaryCloseTimer = setTimeout(finishSummaryClose, 240)
    })
  }

  function finishSummaryClose() {
    clearTimeout(summaryCloseTimer)
    summaryPop.classList.remove('summary-closing')
    summaryPop.hidden = true
  }

  // 文件行 = 子代理 tab 同构：类型标签 + 路径 + 行尾计数（整行浅灰，不可点）。
  function fileRowHtml(kind, p, stat) {
    return (
      '<div class="summary-row summary-file">' +
      (kind ? '<span class="summary-file-kind">' + kind + '</span>' : '') +
      '<span class="summary-file-path">' + escHtml(p) + '</span>' +
      (stat || '') +
      '</div>'
    )
  }

  // 参考文件行（原粘贴/上传行）同样可点：与新建文件同一条目预览（编辑标签页看当前内容）。
  // 只显示文件名；完整相对路径留在 data-file（打开用）与 title（悬停）。
  function pastedRowHtml(p) {
    const name = p.split(/[\\/]/).pop() || p
    return (
      '<button type="button" class="summary-row summary-file summary-file-open" data-file="' + escHtml(p) + '" title="' + escHtml(p) + '">' +
      '<span class="summary-file-kind">参考</span>' +
      '<span class="summary-file-path">' + escHtml(name) + '</span>' +
      '</button>'
    )
  }

  // 网页行（2026-12-14）：当前项目预览页，点击在侧边浏览器打开对应 URL。
  function webRowHtml(w) {
    const name = String(w.name || w.localName || w.url || '')
    return (
      '<button type="button" class="summary-row summary-file summary-file-open" data-web-url="' + escHtml(w.url || '') + '"' +
      ' data-web-label="' + escHtml(w.localName || '') + '" title="' + escHtml(w.url || '') + '">' +
      '<span class="summary-file-path">' + escHtml(name) + '</span>' +
      '</button>'
    )
  }

  // 新建文件行可点：同子代理行打开侧边浏览器，落 edit 内部页看当前内容/本轮改动。
  // 右键 = 侧栏文件树同一套行操作浮窗（summary-newfile 由 registerWorkRows 注册）。
  // 只显示文件名；完整相对路径留在 data-file（打开用）与 title（悬停）。
  function newFileRowHtml(p) {
    const name = String(p).split(/[\\/]/).pop() || String(p)
    return (
      '<button type="button" class="summary-row summary-file summary-file-open summary-newfile" data-file="' + escHtml(p) + '" title="' + escHtml(p) + '">' +
      '<span class="summary-file-path">' + escHtml(name) + '</span>' +
      '</button>'
    )
  }

  // always = 该组常驻：无条目时仍渲染标题（新建文件 / 插件），其余组照旧整组省略。
  // add = 标题右侧「+」浮窗归属（'files' 新建/上传菜单 · 'plugins' 项目插件清单）。
  // 折叠：标题行左侧箭头仿侧栏文件树（网格展开动画），默认展开，收起态按会话 + 组名记忆。
  function groupHtml(title, rows, always, add, hash) {
    if (!rows.length && !always) return ''
    const collapsed = isSummaryGroupCollapsed(hash || '', title)
    const btn = add
      ? '<button type="button" class="summary-add" data-add="' + add + '" title="' +
        (add === 'files' ? '新建 / 上传' : '项目插件清单') + '" aria-label="' +
        (add === 'files' ? '新建 / 上传' : '项目插件清单') + '">' + I.dshPlus + '</button>'
      : ''
    return (
      '<div class="summary-group' + (collapsed ? ' is-collapsed' : '') + '" data-group="' + escHtml(title) + '">' +
      '<div class="summary-group-title">' +
      '<button type="button" class="summary-group-toggle" data-summary-fold="' + escHtml(title) + '"' +
      ' aria-expanded="' + (collapsed ? 'false' : 'true') + '">' +
      '<span class="summary-chev">' + (collapsed ? I.dshChevRight : I.dshChevDown) + '</span>' +
      '<span class="summary-group-name">' + escHtml(title) + '</span></button>' + btn +
      '</div>' +
      '<div class="summary-group-body"><div class="summary-group-body-in"><div class="summary-group-list">' + rows.join('') + '</div></div></div>' +
      '</div>'
    )
  }

  // 插件行（2026-12-05）：清单内条目，点名称打开插件信息页，右侧 × 从清单移除（不改磁盘启停）。
  // 名字带 summary 前缀：hero-bar.js 另有 pluginRowHtml，同一 IIFE 内后定义会覆盖（名称断案）。
  function summaryPluginRowHtml(e) {
    return (
      '<div class="summary-row summary-plugin">' +
      '<button type="button" class="summary-plugin-open" data-plugin-name="' + escHtml(e.n) + '"' +
      ' data-plugin-kind="' + escHtml(e.k) + '" data-plugin-label="' + escHtml(e.l) + '">' +
      '<span class="summary-plugin-name">' + escHtml(e.n) + '</span>' +
      '</button>' +
      '<button type="button" class="summary-plugin-remove" data-plugin-remove="' + escHtml(e.n) +
      '" title="移除" aria-label="移除">' + I.dshClose + '</button>' +
      '</div>'
    )
  }

  // 子代理 / 组员清单（2026-11-30）：行 = 类型 + 描述 + 状态，点击在侧边浏览器打开只读转录。
  const AGENT_STATUS = { running: '运行中', idle: '空闲', completed: '已完成', failed: '失败', killed: '已停止', unknown: '状态未知' }
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c])
  }

  // ---------- 分组「+」浮窗（2026-12-04）----------
  // 新建文件 = work 同款四项菜单（创建文件/文件夹、上传文件/文件夹，落项目根）；插件 = 当前会话所属
  // 项目（全局会话取工作区根）的已安装插件/技能清单，点击任一项加入摘要插件清单（停用项同样可点，
  // 按 @ 点名同路径在后续回合热启用）。
  // 浮窗挂弹窗层 + fixed 定位：摘要面板自身 overflow 会裁切，锚点取「+」按钮矩形。
  const addPop = document.createElement('div')
  addPop.className = 'summary-add-pop'
  addPop.hidden = true
  popLayer().appendChild(addPop)
  let addPopFor = ''

  function closeAddPop() {
    if (!addPop.hidden) addPop.hidden = true
    addPopFor = ''
  }

  function placeAddPop(anchor) {
    addPop.hidden = false
    const r = anchor.getBoundingClientRect()
    const w = addPop.offsetWidth || 220
    const h = addPop.offsetHeight || 0
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8))
    const above = r.top - h - 6
    const top = r.bottom + 6 + h > window.innerHeight - 8 && above > 8 ? above : r.bottom + 6
    addPop.style.left = left + 'px'
    addPop.style.top = Math.max(8, top) + 'px'
  }

  function currentProjLabel() {
    const s = findSession(state.currentHash)
    return s ? sessionProjLabel(s) : ''
  }

  function openFilesMenu(anchor) {
    addPop.innerHTML =
      '<button type="button" class="summary-add-row" data-add-act="create-file">创建文件</button>' +
      '<button type="button" class="summary-add-row" data-add-act="create-dir">创建文件夹</button>' +
      '<button type="button" class="summary-add-row" data-add-act="upload-file">上传文件</button>' +
      '<button type="button" class="summary-add-row" data-add-act="upload-dir">上传文件夹</button>'
    addPopFor = 'files'
    placeAddPop(anchor)
  }

  // 停用项同样可点：点击加入摘要即按 @ 点名同路径热启用（is-off 仅作视觉弱化）。
  function pluginAddRowHtml(x, kind, label) {
    const name = x && x.n
    if (typeof name !== 'string' || !name) return ''
    const on = x.en !== 0
    return (
      '<button type="button" class="summary-add-row summary-add-plugin' + (on ? '' : ' is-off') + '"' +
      ' data-plugin-name="' + escHtml(name) + '" data-plugin-kind="' + kind + '"' +
      ' data-plugin-label="' + escHtml(label) + '">' +
      '<span class="summary-add-name">' + escHtml(name) + '</span>' +
      (x.d ? '<span class="summary-add-desc">' + escHtml(String(x.d)) + '</span>' : '') +
      '</button>'
    )
  }

  // 搜索：按名称 + 描述过滤，命中组才显示标题；全无命中给空态。
  function pluginsMenuHtml(groups, keyword) {
    const q = String(keyword || '').trim().toLowerCase()
    let any = false
    const html = groups.map((g) => {
      const rows = (Array.isArray(g.list) ? g.list : []).filter((x) => {
        if (!x || typeof x.n !== 'string' || !x.n) return false
        if (!q) return true
        return x.n.toLowerCase().includes(q) || String(x.d || '').toLowerCase().includes(q)
      }).map((x) => pluginAddRowHtml(x, g.kind, g.label)).join('')
      if (!rows) return ''
      any = true
      return '<div class="summary-add-title">' + g.title + '</div>' + rows
    }).join('')
    return any ? html : '<div class="summary-add-empty">无匹配项</div>'
  }

  async function openPluginsMenu(anchor) {
    addPopFor = 'plugins'
    addPop.innerHTML = '<div class="summary-add-empty">加载中…</div>'
    placeAddPop(anchor)
    const label = currentProjLabel()
    try {
      const groups = []
      // 项目本地清单（该项目的插件/技能）在前；全局（工作区根）清单在后，本项目没有本地项时仍有内容可看。
      const [local, m] = await Promise.all([ensureProjectCatalog(label), loadGlobalMgrData()])
      if (label) {
        groups.push({ title: '项目插件', list: local.plugins, kind: 'plugin', label })
        groups.push({ title: '项目技能', list: local.skills, kind: 'skill', label })
      }
      const per = (k) => (m && m[k] && m[k].personal) || []
      groups.push({ title: label ? '全局插件' : '插件', list: per('plugins'), kind: 'plugin', label: '' })
      groups.push({ title: label ? '全局技能' : '技能', list: per('skills'), kind: 'skill', label: '' })
      if (addPopFor !== 'plugins' || addPop.hidden) return
      addPop.innerHTML =
        '<div class="summary-add-search">' + I.mag +
        '<input class="summary-add-input" type="search" placeholder="搜索插件 / 技能" aria-label="搜索插件技能"></div>' +
        '<div class="summary-add-body">' + pluginsMenuHtml(groups, '') + '</div>'
      const body = addPop.querySelector('.summary-add-body')
      const inp = addPop.querySelector('.summary-add-input')
      inp.addEventListener('input', () => { body.innerHTML = pluginsMenuHtml(groups, inp.value) })
      placeAddPop(anchor)
    } catch (e) {
      if (addPopFor !== 'plugins' || addPop.hidden) return
      addPop.innerHTML = '<div class="summary-add-empty">读取失败：' + escHtml(e && e.message ? e.message : e) + '</div>'
      placeAddPop(anchor)
    }
  }

  function onAddClick(anchor, kind) {
    if (!addPop.hidden && addPopFor === kind) { closeAddPop(); return }
    if (kind === 'plugins') openPluginsMenu(anchor)
    else openFilesMenu(anchor)
  }

  // 已启用的插件/技能：侧边浏览器内部页 plugin（payload = 名称 + 类型 + 项目 label）。
  function openPluginInfo(name, kind, label) {
    cardBus.callCard({ instanceId: 'floria-side-browser' }, 'page', {
      id: 'plugin',
      payload: { name, kind, label: label || '' },
    }).catch(() => { /* 插件页未在场/未就绪：静默（可后续重开） */ })
  }

  function summaryCreateEntry(isDir) {
    const label = currentProjLabel()
    if (!label) { toast('当前会话不属于项目，无法新建'); return }
    openRenameDialog({
      heading: isDir ? '新建文件夹' : '新建文件',
      placeholder: '输入名称（可带扩展名，如 note.md）',
      okText: '创建',
      value: '',
      onSubmit: async (name) => {
        const res = await fetch(apiUrl('/gateway/file/create'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label, path: '', name, dir: isDir }),
        })
        const data = await res.json()
        if (!res.ok || !data.ok) throw new Error(data.error || '创建失败')
        toast('已创建「' + data.path + '」')
        if (!isDir) openSummaryFile(data.path)
      },
    })
  }

  function summaryUpload(withDir) {
    const label = currentProjLabel()
    if (!label) { toast('当前会话不属于项目，无法上传'); return }
    const inp = document.createElement('input')
    inp.type = 'file'
    inp.multiple = true
    if (withDir) {
      inp.setAttribute('webkitdirectory', '')
      inp.setAttribute('directory', '')
    }
    inp.addEventListener('change', async () => {
      const files = [...(inp.files || [])]
      inp.remove()
      if (!files.length) return
      let okN = 0
      let bad = ''
      for (const f of files) {
        const seg = withDir ? String(f.webkitRelativePath || '').split('/').slice(0, -1).join('/') : ''
        try {
          const res = await fetch(
            apiUrl('/gateway/file/upload?label=' + encodeURIComponent(label) +
              '&path=' + encodeURIComponent(seg) + '&name=' + encodeURIComponent(f.name)),
            { method: 'POST', body: f },
          )
          const data = await res.json().catch(() => ({}))
          if (!res.ok || !data.ok) throw new Error(data.error || 'HTTP ' + res.status)
          okN++
        } catch (e) {
          bad = f.name + '：' + (e.message || e)
        }
      }
      if (bad && !okN) toast('上传失败：' + bad)
      else if (bad) toast(`已上传 ${okN} 个，失败：${bad}`)
      else toast(`已上传 ${okN} 个文件`)
    })
    inp.click()
  }

  addPop.addEventListener('click', (e) => {
    const act = e.target && e.target.closest ? e.target.closest('[data-add-act]') : null
    if (act) {
      const kind = act.getAttribute('data-add-act')
      closeAddPop()
      if (kind === 'create-file') summaryCreateEntry(false)
      else if (kind === 'create-dir') summaryCreateEntry(true)
      else if (kind === 'upload-file') summaryUpload(false)
      else if (kind === 'upload-dir') summaryUpload(true)
      return
    }
    const row = e.target && e.target.closest ? e.target.closest('[data-plugin-name]') : null
    if (!row) return
    const name = row.getAttribute('data-plugin-name')
    if (!name) return
    closeAddPop()
    const hash = state.currentHash || ''
    if (!hash) return
    addSummaryPlugin(hash, {
      n: name,
      k: row.getAttribute('data-plugin-kind') === 'skill' ? 'skill' : 'plugin',
      l: row.getAttribute('data-plugin-label') || '',
    })
    if (lastSummaryFs) renderSummary(lastSummaryFs)
  })

  document.addEventListener('pointerdown', (e) => {
    if (addPop.hidden) return
    const t = e.target
    if (addPop.contains(t)) return
    if (t && t.closest && t.closest('[data-add]')) return
    closeAddPop()
  }, true)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !addPop.hidden) closeAddPop()
  })
  function subagentRowHtml(a) {
    const status = AGENT_STATUS[a.status] || a.status || ''
    const desc = a.description || a.agentId
    return (
      '<button type="button" class="summary-row summary-agent" data-agent="' + escHtml(a.agentId) + '"' +
      ' data-name="' + escHtml(a.description || a.agentType || a.agentId) + '" data-kind="subagent"' +
      ' data-status="' + escHtml(a.status || '') + '" data-running="' + (a.running === true ? '1' : '0') + '">' +
      '<span class="summary-agent-type">' + escHtml(a.agentType || 'general-purpose') + '</span>' +
      '<span class="summary-agent-desc">' + escHtml(desc) + '</span>' +
      '<span class="summary-agent-status ' + escHtml(a.status || '') + '">' + escHtml(status) + '</span>' +
      '</button>'
    )
  }

  // 组员行（2026-11-30）：颜色点 + 名称 + 代理类型 + 状态，点击同子代理打开只读转录。
  // agentId 形如 name@team；颜色只接受 #hex（防注入）。
  const TEAM_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/
  function teammateRowHtml(t) {
    const status = AGENT_STATUS[t.status] || t.status || ''
    const color = typeof t.color === 'string' && TEAM_COLOR_RE.test(t.color) ? t.color : ''
    return (
      '<button type="button" class="summary-row summary-agent summary-teammate" data-agent="' + escHtml(t.agentId) + '"' +
      ' data-name="' + escHtml(t.name || t.agentId) + '" data-kind="teammate"' +
      ' data-status="' + escHtml(t.status || '') + '" data-running="' + (t.running === true ? '1' : '0') + '">' +
      (color ? '<span class="summary-team-dot" style="background:' + color + '"></span>' : '') +
      '<span class="summary-agent-desc summary-team-name">' + escHtml(t.name || t.agentId) + '</span>' +
      '<span class="summary-agent-type">' + escHtml(t.agentType || 'teammate') + '</span>' +
      '<span class="summary-agent-status ' + escHtml(t.status || '') + '">' + escHtml(status) + '</span>' +
      '</button>'
    )
  }

  // 后台任务行（2026-12-06）：本地 shell——类型标签（bash/monitor）+ 命令截断 + 状态
  // （运行中/已完成/失败/已停止）。点击 → 侧边浏览器「shell标签页」内部页。
  function shellRowHtml(s) {
    const cmd = String(s.command || s.description || s.taskId || '')
    const kind = s.kind === 'monitor' ? 'monitor' : 'bash'
    const status = s.status === 'completed' || s.status === 'failed' || s.status === 'killed' ? s.status : 'running'
    const statusText = AGENT_STATUS[status] || status
    return (
      '<button type="button" class="summary-row summary-shell' + (status === 'running' ? '' : ' is-done') +
      '" title="' + escHtml(cmd) + '"' +
      ' data-task="' + escHtml(s.taskId) + '" data-kind="' + kind + '" data-status="' + status + '"' +
      ' data-command="' + escHtml(cmd) + '"' +
      (typeof s.outputFile === 'string' && s.outputFile ? ' data-output="' + escHtml(s.outputFile) + '"' : '') + '>' +
      '<span class="summary-shell-kind">' + kind + '</span>' +
      '<span class="summary-shell-cmd">' + escHtml(cmd) + '</span>' +
      '<span class="summary-agent-status ' + escHtml(status) + '">' + escHtml(statusText) + '</span>' +
      '</button>'
    )
  }

  // 侧边聊天分组（用户定案：渲染代码保留、暂不启用 → 不产出任何 DOM）。
  const SIDE_CHAT_ENABLED = false
  function sideChatGroupHtml() {
    return SIDE_CHAT_ENABLED ? groupHtml('侧边聊天', []) : ''
  }

  // tmp / temp 目录下的文件（含 .tmp / .temp 段）视为临时产物，不进摘要新建列表。
  const TMP_SEG_RE = /(^|\/)(\.?tmp|\.?temp)(\/|$)/i

  // 快照整份替换：null（无会话/无 CLI 快照）→ 圆钮与浮层整体隐藏。
  // 有快照即显示：「新建文件」「插件」两组常驻（无条目也显示标题），其余组有数据才出现。
  // 文件只列两类：粘贴/上传（pasted）与 send_user_file 投递的新建文件（newFiles）。
  function renderSummary(fs) {
    if (!fs) {
      lastSummaryFs = null
      summaryRoot.hidden = true
      closeSummary()
      summaryPop.innerHTML = ''
      return
    }
    lastSummaryFs = fs
    // 消息流刷新会整份重建摘要 DOM：换会话才收起浮窗，同会话保留并在重建后重新锚定。
    const hash = state.currentHash || ''
    if (hash !== lastSummaryHash) {
      lastSummaryHash = hash
      closeAddPop()
    }
    const keepAddFor = addPop.hidden ? '' : addPopFor
    const pasted = Array.isArray(fs.pasted) ? fs.pasted.filter((p) => typeof p === 'string' && p) : []
    const newFiles = Array.isArray(fs.newFiles)
      ? fs.newFiles.filter(
          (p) => typeof p === 'string' && p && !TMP_SEG_RE.test(p),
        )
      : []
    const subagents = Array.isArray(fs.subagents)
      ? fs.subagents.filter((a) => a && typeof a.agentId === 'string' && a.agentId)
      : []
    const teammates = Array.isArray(fs.teammates)
      ? fs.teammates.filter((t) => t && typeof t.agentId === 'string' && t.agentId)
      : []
    const shells = Array.isArray(fs.shells)
      ? fs.shells.filter((s) => s && typeof s === 'object' && typeof s.taskId === 'string' && s.taskId)
      : []
    const plugins = readSummaryPlugins(hash)
    // 网页组：自动列当前项目预览页（起始页磁贴同口径）；异步取回后仅在签名变化时重渲。
    const webLabel = currentProjLabel()
    const webLinks = webLabel && summaryWeb.label === webLabel ? summaryWeb.links : []
    if (webLabel) {
      Promise.resolve(projectPreviewLinks(webLabel)).then((links) => {
        const list = Array.isArray(links) ? links : []
        const sig = webLabel + '\n' + list.map((w) => (w && w.url) || '').join('\n')
        if (summaryWeb.label === webLabel && summaryWeb.sig === sig) return
        summaryWeb = { label: webLabel, sig, links: list }
        if (lastSummaryFs && (state.currentHash || '') === hash) renderSummary(lastSummaryFs)
      }).catch(() => { /* 取预览清单失败：保持空组 */ })
    } else if (summaryWeb.label) {
      summaryWeb = { label: '', sig: '', links: [] }
    }
    summaryRoot.hidden = false
    summaryPop.innerHTML =
      groupHtml('新建文件', newFiles.map(newFileRowHtml), true, 'files', hash) +
      groupHtml('网页', webLinks.map(webRowHtml), false, null, hash) +
      groupHtml('插件', plugins.map(summaryPluginRowHtml), true, 'plugins', hash) +
      groupHtml('参考文件', pasted.map(pastedRowHtml), false, null, hash) +
      groupHtml('后台任务', shells.map(shellRowHtml), false, null, hash) +
      groupHtml('组员', teammates.map(teammateRowHtml), false, null, hash) +
      groupHtml('子代理', subagents.map(subagentRowHtml), false, null, hash) +
      sideChatGroupHtml()
    if (keepAddFor) {
      const anchor = summaryPop.querySelector('[data-add="' + keepAddFor + '"]')
      if (anchor) {
        addPopFor = keepAddFor
        placeAddPop(anchor)
      } else closeAddPop()
    }
    // 常驻：上次开着且本次有数据 → 换会话 / 刷新后自动展开。
    if (summaryWanted && summaryPop.hidden) openSummary()
  }

  // 摘要文件路径相对会话 cwd（项目根 / 全局根），与 edit 页 label 口径一致：
  // 项目会话取项目 label，全局或临时项目会话取空 label（base = 工作区根）。
  function openSummaryFile(path) {
    const s = findSession(state.currentHash)
    const label = s ? sessionProjLabel(s) : ''
    // 摘要保持常驻（只有圆钮切换）：点击不关闭，避免收起后又被状态刷新自动展开造成闪动。
    cardBus.callCard({ instanceId: 'floria-side-browser' }, 'page', {
      id: 'edit',
      payload: { label, path, session: state.currentHash },
    }).catch(() => { /* 卡不在场时静默 */ })
  }

  summaryPop.addEventListener('click', (e) => {
    const addBtn = e.target && e.target.closest ? e.target.closest('[data-add]') : null
    if (addBtn) {
      onAddClick(addBtn, addBtn.getAttribute('data-add') || '')
      return
    }
    // 分组折叠：切换 .is-collapsed、箭头图标与 aria，按会话 + 组名记忆。
    const foldBtn = e.target && e.target.closest ? e.target.closest('[data-summary-fold]') : null
    if (foldBtn) {
      const grp = foldBtn.closest('.summary-group')
      if (grp) {
        const collapsed = !grp.classList.contains('is-collapsed')
        grp.classList.toggle('is-collapsed', collapsed)
        foldBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
        const chev = foldBtn.querySelector('.summary-chev')
        if (chev) chev.innerHTML = collapsed ? I.dshChevRight : I.dshChevDown
        setSummaryGroupCollapsed(state.currentHash || '', foldBtn.getAttribute('data-summary-fold') || '', collapsed)
      }
      return
    }
    // 网页行 → 侧边浏览器打开项目预览页（同起始页磁贴）。
    const webRow = e.target && e.target.closest ? e.target.closest('[data-web-url]') : null
    if (webRow) {
      const url = webRow.getAttribute('data-web-url') || ''
      if (url) {
        const localName = webRow.getAttribute('data-web-label') || currentProjLabel()
        cardBus.callCard({ instanceId: 'floria-side-browser' }, 'open', { url, localName }).catch(() => { /* 卡不在场时静默 */ })
      }
      return
    }
    // 后台任务行 → 侧边浏览器 shell标签页（自动刷新输出；摘要保持常驻）。
    const taskBtn = e.target && e.target.closest ? e.target.closest('[data-task]') : null
    if (taskBtn) {
      const taskId = taskBtn.getAttribute('data-task') || ''
      if (taskId) {
        const session = state.currentHash || ''
        cardBus.callCard({ instanceId: 'floria-side-browser' }, 'page', {
          id: 'task',
          payload: {
            taskId,
            session,
            label: currentProjLabel(),
            outputFile: taskBtn.getAttribute('data-output') || '',
            command: taskBtn.getAttribute('data-command') || '',
            kind: taskBtn.getAttribute('data-kind') || 'bash',
            status: taskBtn.getAttribute('data-status') || 'running',
          },
        }).catch(() => { /* 卡不在场时静默 */ })
      }
      return
    }
    const fileRow = e.target && e.target.closest ? e.target.closest('[data-file]') : null
    if (fileRow) {
      const path = fileRow.getAttribute('data-file') || ''
      if (path) openSummaryFile(path)
      return
    }
    const rm = e.target && e.target.closest ? e.target.closest('[data-plugin-remove]') : null
    if (rm) {
      const name = rm.getAttribute('data-plugin-remove')
      if (name) {
        removeSummaryPlugin(state.currentHash || '', name)
        if (lastSummaryFs) renderSummary(lastSummaryFs)
      }
      return
    }
    const pluginRow = e.target && e.target.closest ? e.target.closest('[data-plugin-name]') : null
    if (pluginRow) {
      const name = pluginRow.getAttribute('data-plugin-name')
      if (name) {
        openPluginInfo(
          name,
          pluginRow.getAttribute('data-plugin-kind') || '',
          pluginRow.getAttribute('data-plugin-label') || '',
        )
      }
      return
    }
    const row = e.target && e.target.closest ? e.target.closest('[data-agent]') : null
    if (!row) return
    const agentId = row.getAttribute('data-agent')
    if (!agentId) return
    const session = state.currentHash || ''
    const status = row.getAttribute('data-status') || ''
    const name = row.getAttribute('data-name') || ''
    const kind = row.getAttribute('data-kind') || ''
    // 同文件行：摘要保持常驻，点击不关闭（避免收起→自动重开的闪动）。
    cardBus.callCard({ instanceId: 'floria-side-browser' }, 'page', {
      id: 'subagent',
      payload: { agentId, session, status, name, kind },
    }).catch(() => { /* 卡不在场时静默（开合按钮自可重开） */ })
  })

export { renderSummary, summaryPluginNames }
