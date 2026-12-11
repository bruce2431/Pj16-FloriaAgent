// 审批回执 + 底栏任务浮窗（2026-12-09 自 inputbar/approval.js 拆出，纯搬迁）

import { gws } from '../engine/gateway.js'
import { I } from '../core/icons.js'
import { esc } from '../core/util.js'
import { live, state } from '../engine/state.js'
import { closeCmdPop } from '../inputbar/commands.js'
import { addError } from './turn-live.js'
import { takeoverEl } from './takeover.js'
import { takeover, approvalPending } from './approval-state.js'
/* @module chat/task-dock.js */
  // 2026-08-26 P0 审批确认送达（Codex）：sendApprove 不再 WS send 后立即 clearTakeover。
  // 进入「提交中」（禁用按钮 + 状态行），等网关 approval-confirmed（CLI 已处理回执）才关卡；
  // approval-rejected（目标不在线）/断连 → 卡片保留 + 可见错误 + 重试按钮；等待无超时（2026-08-26 用户定案，与 CLI 一致，仅凭 confirmed/rejected/dismiss 收尾）。
  function sendApprove(requestId, allowed, qa, perms, message) {
    if (!gws || gws.readyState !== 1) return showApprovalError('连接已断开，审批未送达', requestId, allowed, qa, perms, message)
    // 2026-08-23 web 独立会话：带 sessionId 供网关路由到对应子进程（CLI 会话无此字段走 broadcast 未接入提示）
    const payload = { type: 'approve', requestId, allowed, sessionId: state.currentHash || undefined }
    if (qa && qa.answers) { payload.input = qa.input; payload.answers = qa.answers } // 2026-08-24 提问答复
    if (perms && perms.length) payload.permissions = perms // 2026-08-26 A2：勾选的「记住此规则」→ CLI persistPermissions
    if (typeof message === 'string' && message) payload.message = message // 计划审批「告诉应该怎么改」：deny 的拒绝原因/修改意见
    gws.send(JSON.stringify(payload))
    if (approvalPending && approvalPending.requestId === requestId) approvalPending = null
    approvalPending = { requestId, allowed, qa, perms, message }
    const t = takeoverEl()
    if (t) {
      // 2026-08-30 提问卡改版：.qa-skip（跳过本题）同属提交动作按钮，busy 一并禁用
      t.querySelectorAll('.appr-allow, .appr-deny, .qa-skip, .plan-opt').forEach((b) => { b.disabled = true; b.classList.add('busy') })
      const fbInput = t.querySelector('.plan-fb')
      if (fbInput) fbInput.disabled = true
      let st = t.querySelector('.appr-state')
      if (!st) {
        const btns = t.querySelector('.appr-btns')
        st = document.createElement('div')
        st.className = 'appr-state'
        if (btns) btns.parentNode.appendChild(st)
      }
      st.innerHTML = '<span class="as-wait">正在提交…</span>'
    }
  }
  // P0：审批失败（断连/目标不在线/超时）→ 卡片保留 + 可见错误 + 重试；卡片不在则降级 addError
  function showApprovalError(text, requestId, allowed, qa, perms, message) {
    if (approvalPending && approvalPending.requestId === requestId) approvalPending = null
    const t = takeoverEl()
    if (t && takeover === 'approval') {
      t.querySelectorAll('.appr-allow, .appr-deny, .qa-skip, .plan-opt').forEach((b) => { b.disabled = false; b.classList.remove('busy') })
      const fbInput = t.querySelector('.plan-fb')
      if (fbInput) fbInput.disabled = false
      const fbSend = t.querySelector('.plan-fb-send')
      if (fbSend) fbSend.disabled = !fbInput || !fbInput.value.trim()
      let st = t.querySelector('.appr-state')
      if (!st) {
        const btns = t.querySelector('.appr-btns')
        st = document.createElement('div')
        st.className = 'appr-state'
        if (btns && btns.nextSibling) btns.parentNode.insertBefore(st, btns.nextSibling)
        else if (btns) btns.parentNode.appendChild(st)
      }
      st.innerHTML = `<span class="as-err">${esc(text)}</span><button type="button" class="appr-retry">重试</button>`
      const retry = st.querySelector('.appr-retry')
      if (retry) retry.addEventListener('click', () => sendApprove(requestId, allowed, qa, perms, message))
    } else {
      addError(text)
    }
  }

  // 2026-08-30 网关 pending approval 重放（DSH 同款「待答=会话持久状态」语义）：切会话/WS 重连时
  // 告知网关当前会话 → 网关回放该会话未决 approval（提问瞬间开着别的会话或页面没开 → 切回补弹交互卡，
  // 不再只剩只读兜底卡）。gws 未开/无当前会话时静默跳过（onopen 与 renderSession 双向兜底）。
  function sendSubscribe() {
    if (!gws || gws.readyState !== 1 || !state.currentHash) return
    try { gws.send(JSON.stringify({ type: 'subscribe', sessionId: state.currentHash })) } catch { /* 连接已断 */ }
  }

  // 设备自报类型（2026-09-05）：iPadOS Safari 桌面模式 UA 与 macOS 全同（无 iPad 字样），
  // 网关按 UA 判设备恒显示 Mac——iPad 判定只能前端做（MacIntel + 多点触控），
  // 随 activate 轮询与 WS 连接上报，网关记入 gateway-devices（hint 优先于 UA 判定）。
  // ===== 底栏任务浮窗（2026-09-10；2026-10-04 改 dsh 任务栏形态）=====
  // 数据源 = CLI TodoV2 清单（源码 useTasksV2 单源出口 → /clients WS task-state → 网关 SSE /
  // /gateway/session.tasks 首载）。web 只渲染不复刻判定（根本原则 1）：排序/阻塞语义与 CLI
  // TaskListV2 同构（blockedBy 命中未完成项 = 阻塞变暗；id 升序）；状态显示改 dsh 任务栏的圆点
  // （.td-dot：完成=绿实心 / 进行中=蓝环 / 待办=灰实心，无删除线）。
  // 形态（2026-10-04 定案）：#input-bar 的子元素、贴其上沿（bottom:100%）——收敛态 = 一条完整
  // 头部条（.td-lip，与面板同族白卡，即列表图标 + 「任务」 + 计数 + chevron），点击上展；展开态
  // 面板顶（.td-head）渲同一份头部，下方圆点行列表；宽度 = 输入栏宽 −48px 居中；展开底边与
  // 输入栏上沿留 --td-gap=10px 间距、最高 min(40vh,460px) 内部滚动。
  // 接管卡（审批/提问）在场 → 自动收敛 + 禁点：浮层在场时头部条由 #input-bar.tk-open 隐藏，
  // 此处再清 taskOpen，保证卡撤走后浮窗重现仍是收敛态。
  function taskById(a, b) {
    const na = parseInt(a.id, 10)
    const nb = parseInt(b.id, 10)
    if (!isNaN(na) && !isNaN(nb)) return na - nb
    return String(a.id).localeCompare(String(b.id))
  }
  // 「+」工具栏（#cmd-pop）是否在场（2026-11-06 D）：以 DOM 可见性为准——cmd.open 在风险确认
  // 模态期间仍为真但弹窗已隐藏，那时任务浮窗不必让位（全屏模态本就盖住一切）。
  function cmdPopVisible() {
    const el = $('cmd-pop')
    return !!el && !el.hidden
  }
  function toggleTaskDock() {
    if (takeover) return // 接管卡在场：禁点（卡即输入栏本体，任务浮窗让位）
    // 2026-11-06 D：任务浮窗要展开/收起时先收「+」工具栏（互斥的另一半入口；
    // 打开工具栏时工具栏侧同样会收起本浮窗）。closeCmdPop 回程会重渲本浮窗。
    if (cmdPopVisible()) closeCmdPop()
    live.taskOpen = !live.taskOpen
    renderTaskDock()
  }
  function renderTaskDock() {
    const dock = $('task-dock')
    if (!dock) return
    const panel = $('task-panel')
    const lip = $('task-lip')
    const list = Array.isArray(live.tasks) ? live.tasks : []
    // 无清单（CLI 侧清空/隐藏，或未打开会话）→ 整窗不出现（与 CLI「tasks.length===0 → null」同判）
    if (!list.length || !state.currentHash) {
      dock.hidden = true
      dock.classList.remove('open', 'blocked')
      live.taskOpen = false
      return
    }
    // 2026-11-06 D 弹层互斥：两窗同挂 #input-bar 上沿，展开态会直接叠在一起。工具栏在场时
    // 任务浮窗整窗让位（含收敛把手）；工具栏关闭时 closeCmdPop 重渲本函数恢复。
    if (cmdPopVisible()) {
      dock.hidden = true
      dock.classList.remove('open', 'blocked')
      live.taskOpen = false
      return
    }
    const blocked = !!takeover // 接管卡在场：收敛并禁点
    if (blocked) live.taskOpen = false
    const open = !!live.taskOpen
    const keepTop = open ? panel.scrollTop : 0
    const unresolved = new Set(list.filter((t) => t.status !== 'completed').map((t) => t.id))
    const done = list.filter((t) => t.status === 'completed').length
    const running = list.filter((t) => t.status === 'in_progress').length
    const pending = list.length - done - running
    const items = [...list].sort(taskById).map((t) => {
      const status = t.status // 形状收口在网关 normalizeGatewayTasks（id/subject/status/blockedBy 已净化）
      const blockers = t.blockedBy.filter((id) => unresolved.has(id))
      const dim = blockers.length ? ' dim' : '' // 阻塞行变暗；完成行靠绿点区分（dsh 无删除线/不变暗）
      // 提示文案（不占版面）：阻塞行说明等哪条，进行中行给 CLI spinner 同源的 activeForm
      const tips = []
      if (blockers.length) tips.push('等待前序任务：' + blockers.join('、'))
      if (status === 'in_progress' && t.activeForm) tips.push(t.activeForm)
      const title = tips.length ? ` title="${esc(tips.join(' · '))}"` : ''
      const owner = t.owner ? `<span class="td-owner">@${esc(t.owner)}</span>` : ''
      return `<div class="td-item${dim}" data-st="${status}"${title}>`
        + `<span class="td-dot"></span>`
        + `<span class="td-sub">${esc(t.subject)}</span>${owner}</div>`
    }).join('')
    // dsh 任务栏形态（2026-10-04）：头部=列表图标 + 「任务」 + 计数（N 已完成 · M 进行中 · K 待处理）
    // + chevron；同一份头部既渲进收起把手（.td-lip），也渲进面板顶（.td-head），两态视觉连续。
    const header = '<span class="td-hico">' + I.dshPlan + '</span>'
      + '<span class="td-title">任务</span>'
      + `<span class="td-counts">${done} 已完成 · ${running} 进行中 · ${pending} 待处理</span>`
      + '<span class="td-chev">' + I.dshChevDown + '</span>'
    if (lip) lip.innerHTML = header
    // 面板整体重建（清单事件低频）：头部（点击向下收敛）+ 圆点状态行列表
    panel.innerHTML = '<div class="td-head" role="button" tabindex="0" aria-label="收起任务清单">'
      + header
      + '</div>'
      + `<div class="td-list">${items}</div>`
    dock.hidden = false
    dock.classList.toggle('open', open)
    dock.classList.toggle('blocked', blocked)
    if (lip) {
      lip.onclick = blocked ? null : toggleTaskDock
      lip.disabled = blocked
      lip.setAttribute('aria-expanded', open ? 'true' : 'false')
      lip.title = blocked ? '任务（审批中）' : open ? '收起任务' : '展开任务（' + list.length + ' 项）'
    }
    const head = panel.querySelector('.td-head')
    if (head) {
      head.onclick = blocked ? null : toggleTaskDock
      head.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTaskDock() } }
    }
    if (keepTop) panel.scrollTop = keepTop
  }

export {
  renderTaskDock,
  sendApprove,
  sendSubscribe,
  showApprovalError,
  toggleTaskDock,
}
