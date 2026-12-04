// 会话摘要浮层（2026-11-28）：chat 模式右上角圆钮「摘要」+ 弹出卡片。
// 数据 = CLI files-state 快照（上下文文件 / 变更文件 / 子代理清单；网关只做传输，见 gatewayFilesSnapshot.ts）。
// 有数据才出现；work 模式与 token 门隐藏（CSS 门）。行内文件 = 消息流同款 md 链接 chip
// （图标 + 文本，点击走 feature/mention-nav 的既有派发），不另写一套渲染。
// 子代理行点击 → 侧边浏览器内部页 subagent（只读转录，主对话不变）。
import { cardBus } from '../engine/card-bus.js'
import { state } from '../engine/state.js'
import { I } from '../core/icons.js'
import { mdInlineText } from '../core/markdown.js'
/* @module chat/summary.js */
  const summaryRoot = $('summary-root')
  const summaryBtn = $('summary-btn')
  const summaryPop = $('summary-pop')

  summaryBtn.innerHTML = I.dshPlan
  summaryBtn.addEventListener('click', () => {
    if (summaryRoot.hidden) return
    const open = summaryPop.hidden
    summaryPop.hidden = !open
    summaryBtn.setAttribute('aria-expanded', open ? 'true' : 'false')
  })
  // 点卡片外任意处 / Esc 收起（与 ctx 面板同交互口径）
  document.addEventListener('mousedown', (e) => {
    if (summaryPop.hidden || summaryRoot.contains(e.target)) return
    closeSummary()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !summaryPop.hidden) closeSummary()
  })

  function closeSummary() {
    summaryPop.hidden = true
    summaryBtn.setAttribute('aria-expanded', 'false')
  }

  // md 链接 URL 侧编码（与插入侧同口径）：空格/括号/#/?/% 会拆坏 `[文](url)` 或 parseFileLink，
  // 一律百分号编码；展示文本仍用原始路径。
  function mdUrlPath(p) {
    return p
      .replace(/%/g, '%25')
      .replace(/ /g, '%20')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29')
      .replace(/#/g, '%23')
      .replace(/\?/g, '%3F')
  }

  // 行 = md 文件链接 chip（`[`路径`](路径)` → mention-chip + file-icon，点击交 mention-nav）。
  function fileRowHtml(p) {
    return '<div class="summary-row">' + mdInlineText('[' + '`' + p + '`' + '](' + mdUrlPath(p) + ')') + '</div>'
  }

  function changedRowHtml(c) {
    const stat = c.isNew
      ? '<span class="chg-add">新增</span>'
      : '<span class="chg-add">+' + (Number(c.added) || 0) + '</span> <span class="chg-del">-' + (Number(c.removed) || 0) + '</span>'
    return '<div class="summary-row">' + mdInlineText('[' + '`' + c.path + '`' + '](' + mdUrlPath(c.path) + ')') + '<span class="summary-stat">' + stat + '</span></div>'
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
  function renderSummary(fs) {
    const files = fs && Array.isArray(fs.files) ? fs.files.filter((p) => typeof p === 'string' && p) : []
    const changed = fs && Array.isArray(fs.changed) ? fs.changed.filter((c) => c && typeof c.path === 'string' && c.path) : []
    const subagents = fs && Array.isArray(fs.subagents)
      ? fs.subagents.filter((a) => a && typeof a.agentId === 'string' && a.agentId)
      : []
    const teammates = fs && Array.isArray(fs.teammates)
      ? fs.teammates.filter((t) => t && typeof t.agentId === 'string' && t.agentId)
      : []
    if (!files.length && !changed.length && !subagents.length && !teammates.length) {
      summaryRoot.hidden = true
      summaryPop.hidden = true
      summaryPop.innerHTML = ''
      summaryBtn.setAttribute('aria-expanded', 'false')
      return
    }
    summaryRoot.hidden = false
    summaryPop.innerHTML =
      groupHtml('上下文文件', files.map(fileRowHtml)) +
      groupHtml('变更文件', changed.map(changedRowHtml)) +
      groupHtml('组员', teammates.map(teammateRowHtml)) +
      groupHtml('子代理', subagents.map(subagentRowHtml)) +
      sideChatGroupHtml()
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
