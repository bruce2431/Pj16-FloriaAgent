// 界面状态持久化（localStorage 打补丁读写 + mgrView / 项目槽恢复）

import { state } from './ui-state.js'
/* @module core/storage.js */
  // 界面状态持久化：管理视图内部状态（mgrView）与项目槽存 localStorage；写口恒为 patchUI。
  const UI_KEY = 'floria-ui-v1'
  function patchUI(patch) {
    try {
      const raw = localStorage.getItem(UI_KEY)
      const cur = raw ? JSON.parse(raw) : {}
      localStorage.setItem(UI_KEY, JSON.stringify({ ...cur, ...patch }))
    } catch { /* 存储不可用忽略 */ }
  }
  // 只读整份（不自带段语义）：分表存同一 key 的调用方（外部卡申报缓存）自己取段。写口恒为 patchUI。
  function readUI() {
    try {
      const raw = localStorage.getItem(UI_KEY)
      return raw ? JSON.parse(raw) : null
    } catch { return null }
  }
  function saveMgrView() { patchUI({ mgrView: state.mgrView }) }
  function loadMgrView() {
    try {
      const raw = localStorage.getItem(UI_KEY)
      if (!raw) return
      const d = JSON.parse(raw)
      if (!d || !d.mgrView) return
      const m = { ...state.mgrView, ...d.mgrView }
      // 枚举边界归一（持久化区 = 外部边界）：kind 取插件卡 KINDS 全集，脏值回落缺省；
      // 旧版本的 cat（公开/个人）已随市场入口移除，读盘时丢弃。
      const KINDS = ['plugins', 'skills', 'agents', 'commands', 'hooks', 'mcp', 'apps', 'models']
      if (!KINDS.includes(m.kind)) m.kind = 'plugins'
      delete m.cat
      state.mgrView = m
    } catch { /* 忽略 */ }
  }
  // ---------- 项目槽 ----------
  // 槽 = <项目 label> → 一整套界面状态（键见 sidebar/work-state.js 的 WORK_SLOT_DEF）。
  // live → 槽（唯一写口；saveWork 与切项目共用）。写进 **workSlotKey**（live 当前镜像的那一槽），
  // 不是 workProj——切项目时两者在换指针的瞬间不等，认 workProj 会把旧 live 写进新槽。
  function stashWorkSlot() {
    const key = state.workSlotKey || state.workProj
    if (!key) return
    // activeChat 只记归属本项目的会话：路由停在全局/他项目会话时保留槽里原值。
    const prevAC = state.workSlots[key] && typeof state.workSlots[key].activeChat === 'string' ? state.workSlots[key].activeChat : ''
    state.workSlots[key] = {
      wkMainTab: state.wkMainTab,
      wkChats: state.wkChats.slice(),
      wkFiles: state.wkFiles.slice(),
      activeChat: state.currentHash && state.sessionProject === state.workProj ? state.currentHash : prevAC,
      workFile: state.workFile,
    }
  }
  // 槽 → live（唯一读口）：有槽用槽，无槽回落 def。槽值是持久化区 = 外部边界，逐键类型归一。
  function loadWorkSlot(label, def) {
    const s = (label && state.workSlots[label]) || null
    const str = (k, ok) => (s && typeof s[k] === 'string' && (!ok || ok.includes(s[k])) ? s[k] : def[k])
    const arr = (k) => (s && Array.isArray(s[k]) ? s[k].filter((x) => typeof x === 'string' && x) : def[k].slice())
    state.wkMainTab = str('wkMainTab', ['chat', 'file', 'plugins'])
    state.wkChats = arr('wkChats')
    state.wkFiles = arr('wkFiles')
    state.workFile = str('workFile')
  }
  // 项目槽持久化：落盘时机 = applyPanes（布局落地唯一口）。wkPins 与接口其它段分开写（见 savePins）。
  function saveWork() {
    stashWorkSlot()
    patchUI({ workProj: state.workProj, workSlots: state.workSlots })
  }
  // 置顶集唯一写口（togglePin 调用；read-modify-write 由 patchUI 保证不碰其它段）。
  function savePins() {
    patchUI({ wkPins: state.wkPins })
  }
  // 旧形态（扁平字段 + wkPanes）→ 槽形态的一次性迁移：只取仍然有效的字段。
  function migrateLegacyWork(d, def) {
    const key = typeof d.workProj === 'string' ? d.workProj : ''
    if (!key) return
    const slot = { ...def, wkChats: [], wkFiles: [] }
    if (Array.isArray(d.wkChats)) slot.wkChats = d.wkChats.filter((x) => typeof x === 'string' && x)
    if (Array.isArray(d.wkFiles)) slot.wkFiles = d.wkFiles.filter((x) => typeof x === 'string' && x)
    if (typeof d.workFile === 'string') slot.workFile = d.workFile
    if (d.wkMainTab === 'chat' || d.wkMainTab === 'file' || d.wkMainTab === 'plugins') slot.wkMainTab = d.wkMainTab
    state.workSlots[key] = slot
  }
  // 旧存档清理：去掉已退役的模式/预览/助手字段，避免旧值残留在同一 key 里被反复读。
  function sanitizeStoredUi() {
    const d = readUI()
    if (!d || typeof d !== 'object') return
    const drop = ['sbMode', 'wkPrevW', 'wkAssist', 'wkAssistMode', 'wkAssistH', 'wkPreview', 'wkPvTab', 'wkPvCard', 'newProject', 'wkTab']
    let dirty = false
    for (const k of drop) if (k in d) { delete d[k]; dirty = true }
    if (d.workSlots && typeof d.workSlots === 'object') {
      for (const s of Object.values(d.workSlots)) {
        if (!s || typeof s !== 'object') continue
        for (const k of ['wkTab', 'wkAssist', 'wkAssistMode', 'wkAssistH', 'wkPreview', 'wkPvTab', 'wkPvCard']) {
          if (k in s) { delete s[k]; dirty = true }
        }
      }
    }
    if (dirty) {
      try { localStorage.setItem(UI_KEY, JSON.stringify(d)) } catch { /* 存储不可用忽略 */ }
    }
  }
  function loadWork(def) {
    try {
      sanitizeStoredUi()
      const raw = localStorage.getItem(UI_KEY)
      if (!raw) return
      const d = JSON.parse(raw)
      if (!d) return
      if (typeof d.workProj === 'string') state.workProj = d.workProj
      if (Array.isArray(d.wkPins)) state.wkPins = d.wkPins.filter((x) => typeof x === 'string' && x)
      if (d.workSlots && typeof d.workSlots === 'object') {
        for (const [k, v] of Object.entries(d.workSlots)) if (k && v && typeof v === 'object') state.workSlots[k] = v
      } else {
        migrateLegacyWork(d, def)
      }
      loadWorkSlot(state.workProj, def)
      state.workSlotKey = state.workProj
    } catch { /* 忽略 */ }
  }

export {
  UI_KEY,
  loadMgrView,
  loadWork,
  loadWorkSlot,
  patchUI,
  readUI,
  sanitizeStoredUi,
  saveMgrView,
  savePins,
  saveWork,
  stashWorkSlot,
}
