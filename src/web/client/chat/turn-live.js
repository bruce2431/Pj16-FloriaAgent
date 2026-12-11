// 乐观主张计时 + 回合运行态（2026-12-09 自 inputbar/approval.js 拆出，纯搬迁）

import { CHEV, fmtDur, pendingUserMsgs, statusFlags } from './messages.js'
import { appendMsg } from './stage.js'
import { I } from '../core/icons.js'
import { esc } from '../core/util.js'
import { messagesEl, sendBtn, state, live, connUp } from '../engine/state.js'
import { syncGwSend } from '../inputbar/send.js'
import { firstSendHash } from '../sidebar/recent.js'
import { takeover, turnLive, btnMode } from './approval-state.js'
/* @module chat/turn-live.js */
  // 乐观主张计时起点移交（接管帧 refreshSession/renderSession）：取当前会话/事务未吸收的
  // 开启气泡最早 claimTs——发送瞬间早于落盘 user ts（异步化暂存补投窗口），移交 live.txProcStart
  // 供 bindLiveFoldTimer 续算，「正在处理 Xs」跨接管连续不回跳。
  function claimStartTs() {
    const cur = state.currentHash
    let t0 = 0
    for (const p of pendingUserMsgs) {
      if (p.form !== 'bubble' || !p.claimTs) continue
      if (p.hash !== cur && !(p.hash === '' && firstSendHash === cur)) continue
      if (!t0 || p.claimTs < t0) t0 = p.claimTs
    }
    return t0
  }
  // 主张折叠计时：发送瞬间 T0 起跳字；权威折叠接管后由 bindLiveFoldTimer（数据起点）接棒，
  // 本计时器随主张折叠移除/降级一并停止（claimTick 自检兜停）。
  let claimTimer = null
  function claimTick() {
    const fold = document.getElementById('claim-fold')
    if (!fold || !fold.isConnected) { claimTimerSet(false); return }
    const claims = pendingUserMsgs.filter((p) => p.form === 'bubble' && p.claimTs && (p.hash === state.currentHash || (p.hash === '' && firstSendHash === state.currentHash)))
    if (!claims.length) { claimTimerSet(false); return }
    const t0 = Math.min(...claims.map((p) => p.claimTs))
    const sum = fold.querySelector('summary')
    if (sum) {
      // 2026-09-07 僵死/断连对账（同 bindLiveFoldTimer tick）：乐观窗口 = 消息已发、引擎未应答
      // ——正是「一直思考不说话」第一现场。beat 缺席/落后 ≥150s → 标「无响应」；网关 WS 断 →
      // 标「连接中断」。beat 恢复即消失（每秒 tick 重算，无残留状态）。
      // 同 tick 回合基线规则：beat 早于主张起点 t0 = 上回合残留 → 视同缺席（乐观窗口发送
      // 瞬间恰是新回合开头，旧 beat 必残留，不 clamp 必误标——12:42 实测同根）。
      const rawBeat = live.turnBeat.get(state.currentHash) || 0
      const beatAt = rawBeat >= t0 ? rawBeat : 0
      const staleSec = beatAt ? Math.round((Date.now() - beatAt) / 1000) : Math.round((Date.now() - t0) / 1000)
      // ③ 2026-09-11 审批等待不算「无响应」（同 bindLiveFoldTimer tick 判定，两处同一规则）：
      // 审批卡在场 = 回合阻塞在等用户作答，引擎无产出是预期 → 本帧不参与僵死判定，传 0。
      // 文案/阈值/优先级由 messages.js statusFlags 单源构造（2026-09-11 单状态槽定案：红标即状态，
      // 文案不带前导「·」）。主张折叠体（.done-body）内无 .think-state，故无独占标可挂。
      const flags = statusFlags(connUp, takeover !== 'approval' ? staleSec : 0)
      // 原地续时（2026-09-08 同 bindLiveFoldTimer tick 收口）：节点级更新不 innerHTML 重建。
      // summary 恒「正在处理 + d-dur」；流式预览/红标挂 done-body（2026-09-09 定案：折叠顶
      // 只留「正在处理/已处理」字样，与权威折叠同规则）。
      const durEl = sum.querySelector('.d-dur')
      if (durEl) durEl.textContent = ' ' + fmtDur(Math.round((Date.now() - t0) / 1000))
      const cbody = fold.querySelector('.done-body')
      if (cbody) {
        let flEl = cbody.querySelector('.d-flags')
        if (!flEl) { flEl = document.createElement('span'); flEl.className = 'd-flags'; cbody.appendChild(flEl) }
        flEl.innerHTML = flags
      }
    }
  }
  function claimTimerSet(on) {
    if (on && !claimTimer) { claimTimer = setInterval(claimTick, 1000); claimTick() }
    else if (!on && claimTimer) { clearInterval(claimTimer); claimTimer = null }
  }
  // 本地状态系统行开关（2026-08-28 用户定案：连接/回合结束/审批回执/状态行等本地反馈
  // 一律不插入聊天流，保留接口以便后续更改；错误行 addError 不受影响）
  const SHOW_LOCAL_SYS = false
  function addSystem(text) {
    if (!SHOW_LOCAL_SYS) return
    appendMsg(`<div class="msg msg-system">${esc(text)}</div>`)
  }
  function addError(text) {
    appendMsg(`<div class="msg msg-system" style="color:#ef4444">${esc(text)}</div>`)
  }
  // ---- 回合运行态（2026-09-04 web 打断按钮）：turnLive = 发送按钮形态（发送/停止）。点击停止经
  //      /clients 通路发 {type:'interrupt', sessionId} → 网关精确路由 → CLI onCancel（与 Ctrl+C 同路径）。
  //      2026-09-07 两区重构：turnLive 不再由 procOpen/procClose 维护（链已退役）——由 syncTurnLive()
  //      按 DOM 实况推导：权威 done-live[data-m] 折叠或暂态区乐观主张折叠在场 = 回合运行中；
  //      每次渲染路径末尾（renderTransient / 整页重建）校准，DOM 才是事实源。
  function setBtnMode(mode) {
    if (btnMode === mode) return
    btnMode = mode
    sendBtn.innerHTML = mode === 'stop' ? I.dshStop : I.dshSend
    sendBtn.title = mode === 'stop' ? '打断当前回合' : '发送'
  }
  function syncTurnLive() {
    const has = !!messagesEl.querySelector('details.done-fold.done-live')
    if (has !== turnLive) { turnLive = has; syncGwSend() }
  }
  function procLabel(verb, dur) {
    const live = verb === '正在处理'
    return `<span class="d-chev">${CHEV}</span>${live ? '<span class="df-dot"></span>' : ''}${verb}${dur ? `<span class="d-dur"> ${dur}</span>` : ''}`
  }

export {
  SHOW_LOCAL_SYS,
  addError,
  addSystem,
  claimStartTs,
  claimTick,
  claimTimerSet,
  procLabel,
  setBtnMode,
  syncTurnLive,
}
