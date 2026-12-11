// 审批/回合态共享可变状态（2026-12-09 自 inputbar/approval.js 拆出；单 IIFE 共享作用域，写入口随本件导出）

/* @module chat/approval-state.js */
  // ---- 共享态集中一处（各件直接读写本处变量；跨层写入口见文件尾）----
  // takeover = 'approval' | null，记录当前在场的待审批卡（提问与审批共用）。
  let takeover = null
  // 当前接管卡对应的审批 requestId：多端同看一个会话时，本端未提交过 approve（无 approvalPending），
  // 网关的 approval-confirmed 此前只认本端 pending ⇒ 其它端答完、本端提问栏残留。按 id 比对撤卡。
  let shownApprovalId = null
  // turnLive = 发送按钮形态（发送/停止）；btnMode = 'send' | 'stop'。
  let turnLive = false
  let btnMode = 'send'
  // {requestId, allowed, qa, perms, message}：等待确认中的审批
  let approvalPending = null
  // 分层治理 4C/4D（2026-10-10）：engine 层只读读取口——每次现读，调用方严禁缓存返回值。
  function getTakeover() { return takeover }
  function getShownApprovalId() { return shownApprovalId }
  function getApprovalPending() { return approvalPending }

// —— 跨模块写入口（切割脚本生成）——
export function setTakeover(v) { takeover = v }
export function setTurnLive(v) { turnLive = v }
export function setBtnModeSet(v) { btnMode = v }
export function setApprovalPending(v) { approvalPending = v }

export {
  approvalPending,
  btnMode,
  getApprovalPending,
  getShownApprovalId,
  getTakeover,
  takeover,
  turnLive,
}
