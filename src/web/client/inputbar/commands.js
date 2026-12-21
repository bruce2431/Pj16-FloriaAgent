// 命令菜单 + 项目 seat + 风险确认门（2026-09-10 web-src 模块化切割自 app.js v287；唯一手改处，web/app.js 为生成物）
// 2026-11-07 工具栏模块化：条目层（toolbar/entries.js）、文件层（toolbar/pick.js）、项目隔离（toolbar/scope.js）
// 已切出；本件只留弹窗外壳（打开/关闭/渲染/导航/落地）与项目 seat。

import { I } from '../core/icons.js'
import { loadSessions } from '../engine/sessions.js'
import { state } from '../engine/state.js'
import { esc, toast, newSessionProject, sortedProjects, glassDialog, glassMenus } from '../core/util.js'
import { isTouch } from '../core/device.js'
import { MENTION_PLUGIN_ICON, MENTION_SESSION_ICON, MENTION_SKILL_ICON, MENTION_UP_ICON, closeMentionPop, enterMentionDir, mention, mentionChipIcon, openMentionPopPlus, resetMention, selectMentionItem } from './mention.js'
import { MODEL_CUR, closeModelPop } from './model-select.js'
import { closePermPop } from './permission-select.js'
import { syncGwSend } from './send.js'
import { renderTaskDock } from '../chat/task-dock.js'
import { ensureProjectCatalog, loadGlobalMgrData, MODELS } from '../sidebar/mgr-data.js'
import { cmdEntries, cmdViewKey, groupOf, pickProgressRenders, projTag } from './toolbar/entries.js'
import { ensureProjectElements } from './toolbar/elements.js'
import { pickEnter, pickLabel, refreshPick } from './toolbar/pick.js'
import { mentionIconHtml } from '../feature/mention-icons.js'
import { pickHome } from './toolbar/scope.js'
import { selectProject, setCurrentProject } from '../sidebar/work.js'
/* @module inputbar/commands.js */
  // ---------- 命令菜单 + 模型选择（2026-08-21 dsh 输入栏逻辑移植）----------
  // ⚠️ 数据源 = 本地内置展示数据（⚠️ 非 dsh 真实注册表、非网关接口）：
  // 网关暂无 /gateway/commands 与 /gateway/models，命令列表/模型目录先本地内置供 UI 审阅——
  // 命令 = floria(Claude Code) 真实斜杠命令（claim=带参数/bare=直接执行/risk=需确认门），
  // 模型目录 = 真实 Claude 模型（对齐 dsh ModelDirectory：provider 分组 + reasoning.defaultEffort/efforts[]）。
  // 待网关接口就绪后替换数据源，交互逻辑不变。
  const MOCK_COMMANDS = [
    { name: 'btw', desc: '侧问：不打断主对话', claim: true },
    { name: 'compact', desc: '压缩当前会话上下文', claim: true },
    { name: 'model', desc: '切换模型', claim: true },
    { name: 'permission', desc: '调整权限模式', claim: true },
    { name: 'plan', desc: '进入计划模式', claim: true },
    { name: 'rename', desc: '重命名会话', claim: true },
    { name: 'resume', desc: '继续子代理会话', claim: true },
    { name: 'retry', desc: '重试上一条消息', bare: true },
    { name: 'status', desc: '会话状态', bare: true },
    { name: 'skills', desc: '查看可用技能', bare: true },
    { name: 'plugins', desc: '查看插件清单', bare: true },
  ]
  // 推理等级（全局：Off/Low/High/Max，对齐 CLI effortValue 语义；Off=不发送 effort 参数。2026-08-22 由 per-model reasoning 改为全局）
  const EFFORT_LEVELS = [
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
    { id: 'max', name: 'Max' },
  ]
  // 模型目录（真实凭据池，与 floria MGR 模型 tab 同源）：2026-08-29 直接切模型自动切供应商 →
  // 全池模型可选（items 内 src 以「凭据池」开头的行，跨商直选由网关自动切供应商）；回落 providerModels → items。
  // 2026-08-22 取代 MOCK_MODEL_DIR（anthropic 上游）。

/* @module inputbar/commands.js #2 */
  // 工具栏是 @ 与「+」的唯一弹窗（2026-10-25/2026-11-08 用户定案）：两种手势都在底栏留一个锚点
  // （@ 的位置 / + 点击时的光标位置），此后输入的文本即查询词，结果扁平混排、选中替换该区间。
  // elementSrc = 元素视图当前来源入口（与 view='element' 配对；'' = 预览页顶层声明）。
  // active = 高亮行下标；-1 = 未选（打开/进视图/查询变化时不默认高亮任何行，方向键或鼠标才选中）。
  const cmd = { open: false, view: '', elementSrc: '', status: 'pending', items: [], active: -1, prevActive: -1, submitting: false, confirming: null, acknowledged: false, error: null, vpKey: '' }
  // 工具栏列表的持久节点（见 renderCmdPop）：.viewport / .error 与按 key 复用的行节点。
  let vpEl = null
  let errEl = null
  let rowNodes = new Map()
  let renderRaf = 0
  let mouseDownHandledAt = -1
  // 模型菜单状态（对齐 dsh ModelSelect Pane：root | model | effort）
  const msel = { open: false, pane: 'root', active: 0 }
  const cmdPop = $('cmd-pop')
  const modelPop = $('model-pop')
  const modelSeatEl = $('model-seat')

  // ---- 项目选择器 ----
  // 唯一交互入口 = 左上角（侧栏顶栏）选择器（液态玻璃 Select），
  // 数据源 = state.projects（后端 findProjects）。底栏 #proj-seat 只在会话态显示只读工作文件夹
  // 标识（CSS：#chat-area.in-session 门控），无弹层能力。
  const projSeatEl = $('proj-seat')
  projSeatEl.querySelector('.projIco').innerHTML = I.folder
  projSeatEl.querySelector('.chevron').innerHTML = I.dshChevDown
  // 左上角（侧栏顶栏）项目选择器：液态玻璃 Select（window.FloriaGlassMenus.mountProjectSelect）。
  // 选项行带 .pk-row[data-pk]：work-rows.js 的行右键菜单注册选择器 .hdr-proj-select .pk-row 消费。
  const hdrProjRoot = $('hdr-proj')
  function projectSelectOptions() {
    const rows = [{ value: '', label: '全局（默认）', iconHtml: I.pen }]
    for (const g of sortedProjects()) rows.push({ value: g.label, label: g.label, iconHtml: I.folder })
    return rows
  }
  const hdrSelect = glassMenus().mountProjectSelect({
    container: hdrProjRoot,
    options: projectSelectOptions(),
    value: state.workProj || '',
    title: state.currentHash ? '切换项目' : '当前项目：' + (state.workProj || '全局（默认）'),
    defaultValueText: '全局',
    folderIconHtml: I.folder,
    chevronIconHtml: I.dshChevDown,
    onBeforeOpen: async () => {
      if (cmd.open) closeCmdPop()
      if (msel.open) closeModelPop()
      closeMentionPop()
      // 列表未拉到时先补一次，避免只显示「全局（默认）」行。
      if (!state.projects.length) { try { await loadSessions() } catch { /* 空态呈现 */ } }
      hdrSelect.setOptions(projectSelectOptions())
    },
    onValueChange: (label) => {
      // 渲染由 selectProject 链内的 renderWorkChrome/navigate 落定后触发（selectProject 为 async，此处勿抢跑）。
      if (state.currentHash) selectProject(label || '') // 会话态：切项目 = 离开当前会话
      else setCurrentProject(label || '')
    },
  })
  function renderProjSeat() {
    // 会话态 = 只读（工作文件夹标识）
    const locked = !!state.currentHash
    // 会话态标签 = 该会话所属项目；非会话态 = 新会话目标项目（workProj / state.newProject）。
    // （2026-12-09 用户定案：底栏随所选会话显示其项目，顶栏只随筛选项目 workProj 变化。）
    const target = locked ? state.sessionProject || '' : newSessionProject()
    const label = target || '全局'
    const title = locked ? '工作文件夹：' + label : (target ? '目标项目：' + target : '目标项目：全局（默认）')
    const seatLabel = projSeatEl.querySelector('.projLabel')
    if (seatLabel.textContent !== label) seatLabel.textContent = label
    if (projSeatEl.title !== title) projSeatEl.title = title
    projSeatEl.classList.toggle('locked', locked)
    // 顶栏 = 侧栏筛选项目（workProj）；底栏选目标项目不改这里（会话态切项目 = 离开当前会话）。
    hdrSelect.setValue(state.workProj || '')
    hdrSelect.setOptions(projectSelectOptions())
    hdrSelect.setTitle(state.currentHash ? '切换项目' : '当前项目：' + (state.workProj || '全局（默认）'))
  }
  function closeHdrPop() { hdrSelect.close() }
  renderProjSeat()

  // 逐命令字形（同 dsh ui-commands presentation.ts 的 HOST_FACES 语义：每个内置命令各有图标，
  // 不是整列共用一个「+」）。表外命令回落 dshPlus。字形来源与说明见 core/icons.js 同段注释。
  const CMD_ICON = {
    compact: I.dshCompact,
    model: I.dshSliders,
    permission: I.dshShield,
    plan: I.dshPlan,
    rename: I.dshEditOutline,
    resume: I.dshPlay,
    retry: I.dshRefresh,
    status: I.dshGauge,
    skills: MENTION_SKILL_ICON,
    plugins: MENTION_PLUGIN_ICON,
  }

/* @module inputbar/commands.js #3 */
  // 弹窗的**唯一开链**：输入 @ 与点「+」完全同一条（锚点与查询词由 mention.js 维护）。
  // 有无查询词由 cmdEntries 判：无词 = 首屏入口，有词 = 扁平全局搜索。
  function openCmdPop() {
    const fresh = !cmd.open
    if (msel.open) closeModelPop()
    closePermPop()
    cmd.open = true
    cmd.view = '' // 每次打开都回首屏入口（手势起点一致）
    cmd.elementSrc = ''
    cmd.status = 'ready'
    cmd.active = -1
    cmd.prevActive = -1
    cmd.confirming = null
    cmd.acknowledged = false
    cmd.error = null
    renderCmdPop()
    // 2026-11-06 D 弹层互斥：工具栏打开即收起任务浮窗（renderTaskDock 见工具栏在场整窗让位；
    // 此时 cmdPop.hidden 已被上方 renderCmdPop 置 false，判据生效）。关闭回程由 closeCmdPop 恢复。
    renderTaskDock()
    // 过滤在底栏打字（待办 20 返修）：焦点回底栏，用户继续输入列表即变；触屏不抢焦点（iOS 弹键盘，
    // 与旧搜索框同一处置——用户自己点输入框唤起）。@ 唤起时光标本就在底栏，不重复聚焦。
    if (fresh && !isTouch()) composerFocus()
    if (fresh) {
      // 首次打开确保全局技能/插件清单与目录层已加载（异步），加载完用当前状态重渲
      loadGlobalMgrData().then(scheduleCmdRender).catch(() => {})
      // 当前项目自己的插件/技能（按 label 缓存，同一项目只拉一次）：落地后重渲技能组。
      ensureProjectCatalog(pickHome()).then(scheduleCmdRender).catch(() => {})
      // 预览页声明的元素（同按上下文缓存）：落地后首屏决定是否出现「元素」入口。
      ensureProjectElements(pickHome()).then(scheduleCmdRender).catch(() => {})
      // 文件索引流式进度：按帧合并重渲，不随每批结果各刷一遍整表。
      refreshPick(() => { if (cmd.open && pickProgressRenders()) scheduleCmdRender() })
    }
  }
  function openCmdPopMention() { openCmdPop() }
  function toggleCmdPop() {
    if (cmd.open) { closeCmdPop(); return }
    openMentionPopPlus()
  }
  function closeCmdPop() {
    if (!cmd.open) { resetMention(); return }
    cmd.open = false
    cmd.confirming = null
    cmd.acknowledged = false
    cmdPop.hidden = true
    // 收起即清内容：`.viewport` 连同其 scrollTop 一起消失，下次开窗从顶部起（不把上一轮的
    // 滚动量搬进新一屏——那会让首个分组标题被裁掉半截，用户实报「工具栏又有重叠」）。
    cmdPop.innerHTML = ''
    vpEl = null
    errEl = null
    rowNodes.clear()
    if (renderRaf) { cancelAnimationFrame(renderRaf); renderRaf = 0 }
    cmd.vpKey = ''
    // 2026-11-06 D：工具栏收起 → 任务浮窗重新按本会话清单渲染（互斥解除，恢复收敛/展开态）
    renderTaskDock()
    // @ 锚点/查询词随弹窗一起复位（resetMention 只碰数据，不回调本函数，无环）
    resetMention()
    if (riskCtrl) closeRiskModal()
  }
  // 行图标唯一判据：按 kind 取内置字形；插件/技能优先用条目自声明图标（与管理列表同源）。
  function rowIcon(it) {
    switch (it.kind) {
      case 'entry': return it.icon
      case 'element': return I[it.el.icon] || I.chip
      case 'back': case 'pathup': return MENTION_UP_ICON
      case 'attref': return it.attKind === 'img' ? I.dshImage : I.dshPaperclip
      case 'imgpick': return I.dshImage
      case 'filepick': return I.dshPaperclip
      case 'plugin': return mentionIconHtml('plugin', it.name) || MENTION_PLUGIN_ICON
      case 'skill': return mentionIconHtml('skill', it.name) || MENTION_SKILL_ICON
      case 'session': return MENTION_SESSION_ICON
      case 'path': return mentionChipIcon('path', it.ptype, it.path)
      case 'pathwait': return mentionChipIcon('path', 'file', '')
      default: return CMD_ICON[it.name] || I.dshPlus
    }
  }
  // 流式进度/异步加载的合并重渲：一帧最多一次，避免每批索引结果各刷一遍整表。
  function scheduleCmdRender() {
    if (!cmd.open || renderRaf) return
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0
      if (cmd.open) renderCmdPop()
    })
  }
  // 行节点身份键：同一屏内条目顺序/增删变化时按 key 复用节点（内容未变不碰 DOM）。
  function rowKey(it, used) {
    let base
    switch (it.kind) {
      case 'session': base = 'session:' + (it.sid || it.name); break
      case 'path': base = 'path:' + (it.ptype || '') + ':' + (it.path || it.name); break
      case 'pathup': base = 'pathup:' + (it.path || ''); break
      case 'pathwait': base = 'pathwait:' + it.name + ':' + (it.desc || ''); break
      case 'element': base = 'element:' + ((it.el && it.el.card) || '') + ':' + it.name; break
      case 'entry': base = 'entry:' + it.view + ':' + (it.src || ''); break
      case 'skill': case 'plugin': base = it.kind + ':' + it.name + ':' + (it.proj || ''); break
      case 'cmd': base = 'cmd:' + it.name; break
      case 'attref': base = 'attref:' + (it.md || it.name); break
      default: base = it.kind + ':' + it.name
    }
    const n = used.get(base) || 0
    used.set(base, n + 1)
    return n ? base + '#' + n : base
  }
  // 行内 HTML（按钮本身由节点复用持有，只更新其内容）。
  function rowInnerHtml(it) {
    const ico = rowIcon(it)
    const label = it.kind === 'cmd' ? `/${it.name}` : it.name
    const detail = it.kind === 'path' ? it.path : it.desc
    const tag = it.proj ? `<span class="projTag">${esc(projTag(it.proj))}</span>` : ''
    return `<span class="rowIco">${ico}</span><span class="label">${esc(label)}</span>${detail ? `<span class="detail">${esc(detail)}</span>` : ''}${tag}`
  }
  // 按 key 复用/增删/排序行与分组标题节点：不重建 .viewport，不重建未变行 ⇒
  // 流式进度追加时滚动位置自然保持、鼠标悬停行不被替换（悬停过渡不复位、不闪烁）。
  function syncCmdViewport(flat) {
    const prev = rowNodes
    const next = new Map()
    const ordered = []
    const used = new Map()
    const take = (key) => {
      let n = prev.get(key)
      if (n) prev.delete(key)
      return n
    }
    let lastGrp = ''
    for (let i = 0; i < cmd.items.length; i++) {
      const it = cmd.items[i]
      const g = it.grp || groupOf(it)
      const grp = g === '文件' ? '文件 · ' + pickLabel() : g
      // 「返回」行不单立分组标题（2026-11-06 D）：视图内此前先印「导航」再印该类标题，
      // 两条上箭头/分组叠在顶部像重复了一栏；返回行随该视图的标题下呈现即可。
      if (!(flat || it.kind === 'back' || grp === lastGrp)) {
        const gkey = rowKey({ kind: 'grp', name: grp }, used)
        let gn = take(gkey)
        if (!gn) {
          gn = document.createElement('div')
          gn.className = 'grp'
        }
        if (gn.textContent !== grp) gn.textContent = grp
        next.set(gkey, gn)
        ordered.push(gn)
      }
      if (it.kind !== 'back') lastGrp = grp
      const key = rowKey(it, used)
      let b = take(key)
      if (!b) {
        b = document.createElement('button')
        b.type = 'button'
        b.setAttribute('role', 'option')
        b.dataset.key = key
        b._content = null
      }
      next.set(key, b)
      ordered.push(b)
      const active = i === cmd.active
      const content = rowInnerHtml(it)
      if (b._content !== content) { b.innerHTML = content; b._content = content }
      const cls = active ? 'row rowActive' : 'row'
      if (b.className !== cls) b.className = cls
      const sel = active ? 'true' : 'false'
      if (b.getAttribute('aria-selected') !== sel) b.setAttribute('aria-selected', sel)
      if (b.dataset.idx !== String(i)) b.dataset.idx = String(i)
    }
    for (const n of prev.values()) n.remove()
    rowNodes = next
    // 按目标顺序就位：只移动位置不对的节点（已在位的节点零操作）。
    let cursor = vpEl.firstElementChild
    for (const n of ordered) {
      if (n === cursor) cursor = cursor.nextElementSibling
      else vpEl.insertBefore(n, cursor)
    }
  }
  // 高亮行滚进 .viewport 可视区（只滚列表自身，不牵动页面其它滚动容器）。
  function scrollRowIntoView(row) {
    const r = row.getBoundingClientRect()
    const v = vpEl.getBoundingClientRect()
    if (r.top < v.top) vpEl.scrollTop -= v.top - r.top
    else if (r.bottom > v.bottom) vpEl.scrollTop += r.bottom - v.bottom
  }
  function renderCmdPop() {
    if (!cmd.open) return
    // dsh confirmation gate：确认态下命令卡隐藏，改由全屏 RiskConfirmation 模态接管
    if (cmd.confirming) { cmdPop.hidden = true; renderRiskModal(); return }
    if (!vpEl) {
      vpEl = document.createElement('div')
      vpEl.setAttribute('role', 'listbox')
      vpEl.className = 'viewport'
      cmdPop.appendChild(vpEl)
    }
    if (!errEl) {
      errEl = document.createElement('div')
      errEl.className = 'error'
      errEl.setAttribute('role', 'alert')
      errEl.hidden = true
      cmdPop.appendChild(errEl)
    }
    // 单页分组渲染（无 tab）：四组行列表；已选附件缩略图不在本浮窗重复显示（见下）。
    // 独立搜索框已退役（2026-10-14 待办 20 返修）：过滤文本 = 底栏输入框，列表随底栏
    // 打字自动变化（ctx-meter 在底栏 input 事件里调 renderCmdPop）。
    cmd.items = cmdEntries()
    // 视图切换/查询变化后条目数会变：高亮下标夹回合法区间（-1 = 未选保持未选）。
    if (cmd.active >= cmd.items.length) cmd.active = cmd.items.length - 1
    // 只在「同一屏」内搬运滚动量：视图/查询/浏览层变了就归零（见 cmdViewKey）。
    const vpKey = cmdViewKey()
    const sameView = cmd.vpKey === vpKey
    const keepTop = sameView ? vpEl.scrollTop : 0
    const prevActive = cmd.prevActive
    cmdPop.hidden = false
    if (cmd.error !== null) {
      errEl.hidden = false
      errEl.innerHTML = `<span class="errorText">${esc(cmd.error)}</span>${cmd.status === 'failed' ? `<button type="button" class="retry">重试</button>` : ''}`
      if (vpEl.childElementCount) vpEl.replaceChildren()
      rowNodes.clear()
    } else {
      if (!errEl.hidden || errEl.firstChild) { errEl.hidden = true; errEl.replaceChildren() }
      if (!sameView) { rowNodes.clear(); vpEl.replaceChildren() }
      // 搜索结果（@ 后有查询词）= 扁平时间线，不印分组标题（用户定案「不隔离」）；@ 无词/+ 模式 = 入口视图分组。
      // 未进视图的跨类搜索才是扁平时间线；进了某类视图仍按组显示（导航行与该类标题）。
      syncCmdViewport(!cmd.view && !!mention.q.trim())
      vpEl.scrollTop = keepTop
    }
    cmd.vpKey = vpKey
    // 只有**高亮行真的变了**（键盘/点击导航）才把它滚进视野。
    if (cmd.active !== prevActive) {
      const on = vpEl.querySelector('.row.rowActive')
      if (on) scrollRowIntoView(on)
    }
    cmd.prevActive = cmd.active
  }
  // 行选中（事件委托，弹窗只挂一次监听）：鼠标走 pointerdown（按下即选），触摸/键盘仍走 click。
  // 文件搜索是流式索引，按下与抬起之间可能有新批次重渲；按下态即时命中当前行节点，免疫重渲。
  // mouseDownHandledAt 吃掉同一手势随后的 click（鼠标 click 的 detail ≥ 1；键盘 click 的 detail = 0）。
  cmdPop.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const row = e.target.closest && e.target.closest('.row')
    if (!row || !cmdPop.contains(row)) return
    mouseDownHandledAt = performance.now()
    cmd.active = +row.dataset.idx
    cmdSelect()
  })
  cmdPop.addEventListener('click', (e) => {
    const retry = e.target.closest && e.target.closest('.retry')
    if (retry) { cmd.error = null; cmd.status = 'ready'; renderCmdPop(); return }
    const row = e.target.closest && e.target.closest('.row')
    if (!row || !cmdPop.contains(row)) return
    if (e.detail !== 0 && performance.now() - mouseDownHandledAt < 1000) return
    cmd.active = +row.dataset.idx
    cmdSelect()
  })
  // 风险确认门（液态玻璃壳）：checkbox 勾选后才可确认
  let riskCtrl = null
  function riskBodyHtml(o) {
    const body = document.createElement('div')
    body.className = 'fgd-stack'
    const warning = document.createElement('div')
    warning.className = 'fgd-warning'
    warning.innerHTML = I.dshWarn + '<p>' + esc(o.risk) + '</p>'
    const label = document.createElement('label')
    label.className = 'fgd-ack'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = !!cmd.acknowledged
    const span = document.createElement('span')
    span.textContent = '我已了解该操作的风险'
    input.addEventListener('change', () => cmdAck(input.checked))
    label.appendChild(input)
    label.appendChild(span)
    body.appendChild(warning)
    body.appendChild(label)
    return body
  }
  function renderRiskModal() {
    const o = cmd.confirming
    if (!o) {
      if (riskCtrl) closeRiskModal()
      return
    }
    if (riskCtrl) {
      riskCtrl.setActionDisabled(1, !cmd.acknowledged)
      return
    }
    const body = riskBodyHtml(o)
    let ctrl = null
    ctrl = glassDialog().open({
      title: '执行 /' + o.name + '？',
      body,
      bodyClassName: 'fgd-stack min-h-0 overflow-y-auto',
      actions: [
        { label: '取消', variant: 'quiet', value: 'cancel' },
        {
          label: '确认执行',
          variant: 'solid',
          value: 'confirm',
          disabled: !cmd.acknowledged,
          run: () => { cmdConfirm() },
        },
      ],
      onClose: () => {
        if (riskCtrl !== ctrl) return
        riskCtrl = null
        cmd.confirming = null
        cmd.acknowledged = false
        renderCmdPop()
      },
    })
    riskCtrl = ctrl
  }
  // 取消确认：清除确认态、恢复命令列表（dsh cancelConfirmation：确认卡关闭、列表重显）
  function closeRiskModal() {
    cmd.confirming = null
    cmd.acknowledged = false
    if (riskCtrl) {
      const c = riskCtrl
      riskCtrl = null
      c.close('dismiss')
    }
    renderCmdPop()
  }
  function cmdMove(d) {
    const n = cmd.items.length
    if (!n) return
    cmd.active = cmd.active < 0 ? (d > 0 ? 0 : n - 1) : (cmd.active + d + n) % n
    renderCmdPop()
  }
  // 统一选择分发（2026-09-09 二轮）：图片行=选图（选完 img-file change 关浮窗）；技能/会话=chip 追加输入栏；
  // 命令=原链（risk→确认门 / settle→写入输入栏）
  function cmdSelect() {
    const it = cmd.items[cmd.active]
    if (!it || cmd.submitting) return
    // 入口视图导航（两个模式共用，必须先于 @ 落地判：否则 @ 里点「文件」会被当成插入 [插件:文件] 胶囊）：
    // 入口行 = 进入该类（此后查询词只在该类里搜）；返回行 = 回首屏。
    if (it.kind === 'entry') { cmd.view = it.view; cmd.elementSrc = it.src || ''; cmd.active = -1; cmd.prevActive = -1; renderCmdPop(); return }
    if (it.kind === 'back') { cmd.view = ''; cmd.elementSrc = ''; cmd.active = -1; cmd.prevActive = -1; renderCmdPop(); return }
    if (it.kind === 'imgpick') { $('img-file').click(); return }
    if (it.kind === 'filepick') { $('file-upload').click(); return }
    if (it.kind === 'pathwait') return // 占位行不可选（清单未就绪）
    // 指令行：风险命令走确认门，其余直接写入输入栏执行。
    if (it.kind === 'cmd') {
      const o = it.ref
      if (o.risk) { cmd.confirming = o; cmd.acknowledged = false; renderCmdPop(); return }
      cmdSettle(o)
      return
    }
    // 其余条目统一落地到锚点（@ 位置 / + 点击时的光标），替换已输入的查询区间：
    // 目录下钻重渲、目录/文件/会话/技能/插件插 chip、上传附件把正文引用写回。
    selectMentionItem(it)
  }
  // 进入目录（Tab 键）：只对目录行生效，非目录行不动（Tab 不该把会话/技能当目录钻）。
  function cmdEnterDir() {
    if (cmd.active < 0) return false
    const it = cmd.items[cmd.active]
    if (!it || !enterMentionDir(it)) return false
    return true
  }
  function cmdAck(v) { cmd.acknowledged = v; renderCmdPop() }
  function cmdConfirm() {
    if (!cmd.confirming || !cmd.acknowledged) return
    const o = cmd.confirming
    cmd.confirming = null
    cmd.acknowledged = false
    cmdSettle(o)
  }
  // 选择落地：把命令文本写入输入栏（claim 带参数提示 / bare 直接插入），回车发送由 CLI 端执行；本地展示同闭环
  function cmdSettle(o) {
    setInputText(o.claim ? `/${o.name} ` : `/${o.name}`)
    closeCmdPop()
    composerFocus()
  }
  // CM6 接管后 = doc 全文替换（composerSetText 内含 readOnly 阀 + 触发 updateListener → syncGwSend）
  function setInputText(text) {
    composerSetText(text)
    syncGwSend()
  }

  // ---- 模型选择（dsh ModelSelect 移植：trigger 显示「模型名 · 推理等级」，root 两行 Model/Effort 各自 drill）----
  // 当前选中模型 id：本地 MODEL_CUR 优先，未同步时回落 MODELS 的 activeModel/model（凭据池同源）
export {
  EFFORT_LEVELS,
  MOCK_COMMANDS,
  closeCmdPop,
  closeHdrPop,
  closeRiskModal,
  cmd,
  cmdAck,
  cmdConfirm,
  cmdEnterDir,
  cmdMove,
  cmdPop,
  cmdSelect,
  cmdSettle,
  modelPop,
  modelSeatEl,
  msel,
  renderCmdPop,
  renderProjSeat,
  renderRiskModal,
  scheduleCmdRender,
  setInputText,
  toggleCmdPop,
}
