// 会话摘要（2026-11-28；2026-12-04 改为卡内右窗）：顶栏圆钮「摘要」，面板在 #session-card 内、
// 与 #chat-scroll 同级（见 index.html）。展开时给 #chat-area 加 .has-summary，滚动层右缩让位，
// 消息、.pin-stage 与底栏按同一 --summary-w 同步重排（强绑定，切换时禁用底栏过渡）。无拖拽、无分隔线。
// 开合常驻：只有再点圆钮才收起，点外部 / Esc 不收；状态存 localStorage，换会话与刷新后保持。
// 数据 = CLI files-state 快照（粘贴/上传文件 / 新建文件 / 子代理清单；网关只做传输，见 gatewayFilesSnapshot.ts）。
// 有数据才出现；work 模式与 token 门隐藏（CSS 门）。
// 文件行 = 子代理同款 tab（类型标签 + 路径 + 行尾计数，浅灰字），只列「新建」与「粘贴/上传」，不渲染 md 链接。
// 子代理行点击 → 侧边浏览器内部页 subagent（只读转录，主对话不变）。
import { cardBus } from '../engine/card-bus.js'
import { state, messagesEl, chatArea } from '../engine/state.js'
import { I } from '../core/icons.js'
import { stageSync } from './stage.js'
/* @module chat/summary.js */
  const summaryRoot = $('summary-root')
  const summaryBtn = $('summary-btn')
  const summaryPop = $('summary-pop')
  const chatScroll = $('chat-scroll')
  let summaryAnimRaf = 0

  // 常驻开合状态：只有圆钮切换会改写；换会话 / 刷新沿用上次。
  const SUMMARY_OPEN_KEY = 'floria.summary.open'
  let summaryWanted = false
  try { summaryWanted = localStorage.getItem(SUMMARY_OPEN_KEY) === '1' } catch { /* 私密模式忽略 */ }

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
    withScrollAnchor(() => {
      summaryPop.hidden = false
      chatArea.classList.add('has-summary')
      summaryBtn.setAttribute('aria-expanded', 'true')
    })
  }

  function closeSummary() {
    if (summaryPop.hidden) {
      summaryBtn.setAttribute('aria-expanded', 'false')
      return
    }
    withScrollAnchor(() => {
      summaryPop.hidden = true
      chatArea.classList.remove('has-summary')
      summaryBtn.setAttribute('aria-expanded', 'false')
    })
  }

  // 文件行 = 子代理 tab 同构：类型标签 + 路径 + 行尾计数（整行浅灰，不可点）。
  function fileRowHtml(kind, p, stat) {
    return (
      '<div class="summary-row summary-file">' +
      '<span class="summary-file-kind">' + kind + '</span>' +
      '<span class="summary-file-path">' + escHtml(p) + '</span>' +
      (stat || '') +
      '</div>'
    )
  }

  function pastedRowHtml(p) {
    return fileRowHtml('粘贴', p, '')
  }

  function newFileRowHtml(c) {
    const added = Number(c.added) || 0
    return fileRowHtml('新建', c.path, added > 0 ? '<span class="summary-stat">+' + added + '</span>' : '')
  }

  function groupHtml(title, rows) {
    if (!rows.length) return ''
    return '<div class="summary-group-title">' + title + '</div>' + rows.join('')
  }

  // 子代理 / 组员清单（2026-11-30）：行 = 类型 + 描述 + 状态，点击在侧边浏览器打开只读转录。
  const AGENT_STATUS = { running: '运行中', idle: '空闲', completed: '已完成', failed: '失败', killed: '已停止', unknown: '状态未知' }
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c])
  }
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

  // 侧边聊天分组（用户定案：渲染代码保留、暂不启用 → 不产出任何 DOM）。
  const SIDE_CHAT_ENABLED = false
  function sideChatGroupHtml() {
    return SIDE_CHAT_ENABLED ? groupHtml('侧边聊天', []) : ''
  }

  // 快照整份替换：null / 全部分组皆空 → 圆钮与浮层整体隐藏。
  // 文件只列两类：粘贴/上传（pasted）与新建（changed 里 isNew 的）；改动已有文件不进摘要。
  function renderSummary(fs) {
    const pasted = fs && Array.isArray(fs.pasted) ? fs.pasted.filter((p) => typeof p === 'string' && p) : []
    const newFiles = fs && Array.isArray(fs.changed)
      ? fs.changed.filter((c) => c && c.isNew === true && typeof c.path === 'string' && c.path)
      : []
    const subagents = fs && Array.isArray(fs.subagents)
      ? fs.subagents.filter((a) => a && typeof a.agentId === 'string' && a.agentId)
      : []
    const teammates = fs && Array.isArray(fs.teammates)
      ? fs.teammates.filter((t) => t && typeof t.agentId === 'string' && t.agentId)
      : []
    if (!pasted.length && !newFiles.length && !subagents.length && !teammates.length) {
      summaryRoot.hidden = true
      closeSummary()
      summaryPop.innerHTML = ''
      return
    }
    summaryRoot.hidden = false
    summaryPop.innerHTML =
      groupHtml('新建文件', newFiles.map(newFileRowHtml)) +
      groupHtml('粘贴文件', pasted.map(pastedRowHtml)) +
      groupHtml('组员', teammates.map(teammateRowHtml)) +
      groupHtml('子代理', subagents.map(subagentRowHtml)) +
      sideChatGroupHtml()
    // 常驻：上次开着且本次有数据 → 换会话 / 刷新后自动展开。
    if (summaryWanted && summaryPop.hidden) openSummary()
  }

  summaryPop.addEventListener('click', (e) => {
    const row = e.target && e.target.closest ? e.target.closest('[data-agent]') : null
    if (!row) return
    const agentId = row.getAttribute('data-agent')
    if (!agentId) return
    const session = state.currentHash || ''
    const status = row.getAttribute('data-status') || ''
    const name = row.getAttribute('data-name') || ''
    const kind = row.getAttribute('data-kind') || ''
    closeSummary()
    cardBus.callCard({ instanceId: 'floria-side-browser' }, 'page', {
      id: 'subagent',
      payload: { agentId, session, status, name, kind },
    }).catch(() => { /* 卡不在场时静默（开合按钮自可重开） */ })
  })

export { renderSummary }
