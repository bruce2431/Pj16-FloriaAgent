// 权限模式选择（与模型选择器同一套件：.trigger chip + #perm-pop 弹层，共用 .cell/.option 样式）。
// 会话态显示并切换该会话的权限模式（POST /gateway/permission-mode → 网关路由 CLI）；首页选择
// 新会话目标模式，随建会话下发 --permission-mode 启动参数（一次性，建会话后清空）。

import { I } from '../core/icons.js'
import { apiSetPermissionMode } from '../engine/gateway.js'
import { state } from '../engine/state.js'
import { esc, toast } from '../core/util.js'
import { isTouch } from '../core/device.js'
import { closeCmdPop } from './commands.js'
import { closeMentionPop } from './mention.js'
import { closeModelPop, msel } from './model-select.js'
/* @module inputbar/permission-select.js */
  // 外部权限模式（与 CLI ExternalPermissionMode 同集；顺序同 Shift+Tab 循环：默认→接受编辑→计划→跳过→不再询问）
  const PERM_MODES = [
    { id: 'default', name: '默认' },
    { id: 'acceptEdits', name: '接受编辑' },
    { id: 'plan', name: '计划模式' },
    { id: 'bypassPermissions', name: '跳过权限' },
    { id: 'dontAsk', name: '不再询问' },
  ]
  const permPop = $('perm-pop')
  const permSeatEl = $('perm-seat')
  // 弹层状态（对齐模型菜单 msel：open + 键盘高亮下标）
  const psel = { open: false, active: 0 }
  // 当前权限模式：会话内 = 该会话后端上报（/gateway/session.permissionMode / SSE permission-mode）；
  // 首页（新会话）= 待定的新会话权限模式（建会话时随 wsession 下发）。
  let reportedPerm = null
  let newSessionPerm = ''
  function permName(id) {
    const hit = PERM_MODES.find(m => m.id === id)
    return hit ? hit.name : '默认'
  }
  function currentPermMode() {
    if (state.currentHash) return reportedPerm || 'default'
    return newSessionPerm || 'default'
  }
  function renderPermSeat() {
    const id = currentPermMode()
    const label = permSeatEl.querySelector('.triggerLabel')
    if (label) label.textContent = permName(id)
    permSeatEl.title = '权限模式：' + permName(id)
  }
  // 会话载入点（renderSession 首载 / 刷新回程 / 回首页复位）传入后端上报值；undefined/null = 无上报（默认）。
  function applySessionPermissionMode(mode) {
    reportedPerm = typeof mode === 'string' && mode ? mode : null
    renderPermSeat()
  }
  function getNewSessionPermissionMode() { return newSessionPerm }
  function setNewSessionPermissionMode(v) {
    newSessionPerm = typeof v === 'string' ? v : ''
    renderPermSeat()
  }
  function togglePermPop() {
    if (psel.open) { closePermPop(); return }
    if (msel.open) closeModelPop()
    closeCmdPop()
    closeMentionPop()
    psel.open = true
    const cur = currentPermMode()
    psel.active = Math.max(0, PERM_MODES.findIndex(m => m.id === cur))
    renderPermPop()
    if (!isTouch()) composerFocus()
  }
  function closePermPop() {
    if (!psel.open) return
    psel.open = false
    permPop.hidden = true
    permSeatEl.querySelector('.chevron')?.classList.remove('open')
  }
  function permEscape() { closePermPop() }
  function permMove(d) {
    const n = PERM_MODES.length
    if (!n) return
    psel.active = (psel.active + d + n) % n
    renderPermPop()
  }
  function renderPermPop() {
    if (!psel.open) return
    const cur = currentPermMode()
    psel.active = Math.min(psel.active, PERM_MODES.length - 1)
    let html = ''
    PERM_MODES.forEach((m, i) => {
      const on = i === psel.active ? ' on' : ''
      const selected = m.id === cur
      html += `<button type="button" class="option${on}" data-idx="${i}" role="menuitemradio" aria-checked="${selected}"><span class="optionCopy"><span class="modelName">${esc(m.name)}</span></span><span class="check">${selected ? I.dshCheck : ''}</span></button>`
    })
    permPop.innerHTML = html
    permPop.hidden = false
    permSeatEl.querySelector('.chevron')?.classList.add('open')
    permPop.querySelectorAll('.option').forEach(b => b.addEventListener('click', () => { psel.active = +b.dataset.idx; permChoose() }))
    const on = permPop.querySelector('.option.on')
    if (on) on.scrollIntoView({ block: 'nearest' })
  }
  function permChoose() {
    const row = PERM_MODES[psel.active]
    if (!row) return
    if (row.id === currentPermMode()) { closePermPop(); return }
    const hash = state.currentHash
    const prev = reportedPerm
    if (hash) reportedPerm = row.id
    else newSessionPerm = row.id
    renderPermSeat()
    closePermPop()
    if (!hash) return
    // 会话内：立即上显，随后端上报校准；失败回滚到上报值。
    void apiSetPermissionMode({ sessionId: hash, mode: row.id }).then(r => {
      if (r.ok) return
      if (state.currentHash === hash) { reportedPerm = prev; renderPermSeat() }
      toast('切换失败 · 目标会话未在线')
    })
  }
  renderPermSeat()

export {
  PERM_MODES,
  applySessionPermissionMode,
  closePermPop,
  currentPermMode,
  getNewSessionPermissionMode,
  permEscape,
  permMove,
  permPop,
  permSeatEl,
  psel,
  renderPermSeat,
  setNewSessionPermissionMode,
  togglePermPop,
}
