// composer takeover 浮层（2026-12-09 自 inputbar/approval.js 拆出，纯搬迁）

import { inputBarEl } from '../engine/state.js'
import { scrollBottom } from './stage.js'
import { renderTaskDock } from './task-dock.js'
import { takeover, shownApprovalId } from './approval-state.js'
/* @module chat/takeover.js */
  // ---- composer takeover（2026-10-24 用户定案：底栏不再变形，改为底栏上方独立浮层）----
  //      takeover = 'approval' | null，记录当前在场的待审批卡（提问与审批共用，2026-09-11 ④ 起只读
  //      提问卡的 'ask' 接管已移除，见 chat/messages.js askLineHtml 注）。
  //      形态：卡片是浮在输入栏上方的图层（#composer-takeover absolute bottom:100%），从底栏背后
  //      向上滑出；输入栏几何/外观/焦点完全不动（不隐藏输入内容组、不改高度、不 blur），草稿天然存活；
  //      聊天区不让位（不改 #chat-scroll padding）——底栏衍生 UI 一律是消息流之上的覆盖层。 ----
  const takeoverEl = () => $('composer-takeover')
  // 2026-10-24 重做（用户定案「不要用低栏变形，从底栏滑出、悬浮在其上；聊天区不用让位；
  // 底栏衍生的一切 UI 都是消息流上面一个图层」）：
  //   ①卡片是独立浮层，几何/外观不参与输入栏布局——输入栏高度、padding、焦点、草稿全不受影响；
  //   ②出入场 = 卡片在裁剪盒（bottom:100%）内 translateY 上滑/下滑，上滑起点整块藏进底栏背后，
  //     视觉上「从底栏滑出」；换题/重渲染（卡已展开）不重播入场动画；
  //   ③聊天区零让位：不写 #chat-scroll padding，卡片覆盖在消息流之上；
  //   ④动画所有权收敛到 tkToken：收起途中来新卡则沿用当前位移续走，不留「动画中」残留。
  const SLIDE_MS = 320 // = styles.css #composer-takeover .appr-card 的 transform 过渡时长
  let tkToken = 0
  function showTakeover(html, kind) {
    ++tkToken // 作废进行中的收起收尾
    const t = takeoverEl()
    if (!t) return
    const wasOpen = !!takeover
    const wasClosing = t.classList.contains('tk-out')
    takeover = kind
    t.innerHTML = html
    t.hidden = false
    t.classList.remove('tk-out')
    inputBarEl.classList.add('tk-open') // 仅作状态标记（任务浮窗让位）；不改输入栏视觉
    if (!wasOpen && !wasClosing) {
      // 首次出卡：先让浏览器渲染「藏在底栏背后」的首帧，再起播上滑
      t.classList.remove('tk-in')
      void t.offsetHeight
    }
    t.classList.add('tk-in')
    renderTaskDock() // 接管卡在场 → 任务浮窗收敛并让位（状态标记 tk-open 隐藏其头部条）
    scrollBottom()
  }
  function clearTakeover() {
    if (!takeover) return
    const my = ++tkToken
    takeover = null
    shownApprovalId = null
    const t = takeoverEl()
    if (!t) { inputBarEl.classList.remove('tk-open'); renderTaskDock(); return }
    t.classList.remove('tk-in')
    t.classList.add('tk-out') // 下滑回底栏背后 + 淡出；tk-open 保留到收尾，任务浮窗不提前闪现
    setTimeout(() => {
      if (my !== tkToken) return
      t.hidden = true
      t.innerHTML = ''
      t.classList.remove('tk-out')
      inputBarEl.classList.remove('tk-open')
      renderTaskDock() // 浮动层撤走 → 任务浮窗恢复（仍是收敛态）
    }, SLIDE_MS)
    renderTaskDock() // 卡撤走 → 任务浮窗恢复（仍是收敛态，由用户点开）
  }

export {
  SLIDE_MS,
  clearTakeover,
  showTakeover,
  takeoverEl,
}
