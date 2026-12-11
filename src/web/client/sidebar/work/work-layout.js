// 布局落地：侧栏开关锚定 / 聊天与文件 tab 开集 / 主区三态不变量 applyPanes。（符号经单 IIFE 共享作用域可见）
import { isTempProjLabel } from '../../core/util.js'
import { inputWrap } from '../../engine/state.js'
import { syncSideBrowserScope } from '../../feature/side-browser/side-browser-host.js'
/* @module sidebar/work/work-layout.js */

  // 主区当前显示的内容（唯一判定）：插件页是独立第三态；其余按 wkMainTab（要看文件且确有文件才给 file）。
  function wkShownTab() {
    if (state.wkMainTab === 'plugins' && state.workProj) return 'plugins'
    if (state.wkMainTab === 'file' && state.workFile) return 'file'
    return 'chat'
  }

  // ---------- 编辑卡底部输入栏（右键「显示输入栏」） ----------
  // 底栏是单例 #input-wrap，条件满足时整枚移进 #work-editor 流内贴底，否则移回会话卡/空态台面。
  function wkEdInputOn() {
    return wkShownTab() === 'file' && !!wkEdGetPrefs().input
  }
  function applyWkEdInput() {
    const ed = $('work-editor')
    if (!ed) return
    const on = wkEdInputOn()
    ed.classList.toggle('wk-ed-with-input', on)
    if (on) {
      if (inputWrap.parentNode !== ed) ed.appendChild(inputWrap)
      inputWrap.classList.add('docked')
      chatArea.classList.add('in-session')
      return
    }
    if (inputWrap.parentNode !== ed) return // 不在编辑器里：落位归路由既有 stage/chat 链
    const inSession = !!state.currentHash
    mountInput(inSession ? 'chat' : 'stage')
    inputWrap.classList.toggle('docked', inSession)
    chatArea.classList.toggle('in-session', inSession)
  }

  // 打开的聊天 tab 开放集：真源 = state.wkChats（持久化、按项目分槽）。
  // 条目 = 会话 hash（不含 WK_NEW_TAB）；激活键 = 当前路由（currentHash；空 = 首页 ⇒ 'new'）。
  const wkActiveKey = () => state.currentHash || WK_NEW_TAB
  const wkKeyHash = (key) => (key === WK_NEW_TAB ? '' : key)
  const wkTabName = (key) => {
    if (key === WK_NEW_TAB) return '新对话'
    const s = findSession(key)
    return (s && s.title) || '未命名会话'
  }
  // 开放集只含当前项目的会话。查无此会话（列表未拉/刷新窗口）不判——「未知」≠「别的项目」。
  function wkEnsureTab(key) {
    if (key !== WK_NEW_TAB && !workScopeOk(key)) return
    if (!state.wkChats.includes(key)) state.wkChats.push(key)
  }
  function wkEnsureFileTab(p) { if (p && !state.wkFiles.includes(p)) state.wkFiles.push(p) }
  // 关一枚聊天 tab（× 只从顶栏移除，不删会话）。激活项被关 → 切右邻/左邻；全无 → 回首页空态。
  function wkCloseTab(key) {
    const i = state.wkChats.indexOf(key)
    if (i < 0) return
    const active = wkActiveKey() === key
    state.wkChats.splice(i, 1)
    if (!active) { applyPanes(); return }
    const next = state.wkChats[i] != null ? state.wkChats[i] : state.wkChats[i - 1]
    if (next != null) {
      navigate(next === WK_NEW_TAB ? '#/' : '#/' + encodeURIComponent(next))
      return
    }
    if (state.wkMainTab === 'chat') navigate('#/') // 聊天 tab 全关且正在聊天态：回空态首页
    applyPanes()
  }
  // 路由落地后并入开放集并重渲顶栏（唯一外部入口，chat/route.js 调）：恒不含 new 哨兵；
  // 已知归属的外项目条目一并清剿（自愈历史污染）。
  function syncOpenTabs() {
    const key = wkActiveKey()
    for (let i = state.wkChats.length - 1; i >= 0; i--) {
      const k = state.wkChats[i]
      if (k === WK_NEW_TAB || (findSession(k) && !workScopeOk(k))) state.wkChats.splice(i, 1)
    }
    if (key !== WK_NEW_TAB) wkEnsureTab(key)
    renderTopbar()
  }

  // 布局落地（不变量判定唯一处 + 布局类的唯一写口）：聊天 / 文件 / 插件至少一个在场；
  // 所选页缺内容时回落到聊天态。
  function applyPanes() {
    const wasFile = chatArea.classList.contains('wk-show-file')
    const willFile = wkShownTab() === 'file'
    if (wasFile && !willFile) wkEdCaptureScroll()
    if (state.wkMainTab === 'file' && !state.workFile) state.wkMainTab = 'chat'
    const k = wkActiveKey()
    if (wkShownTab() === 'chat' && k !== WK_NEW_TAB) wkEnsureTab(k)
    wkEnsureFileTab(state.workFile)
    const shown = wkShownTab()
    chatArea.classList.toggle('wk-show-chat', shown === 'chat')
    chatArea.classList.toggle('wk-show-file', shown === 'file')
    chatArea.classList.toggle('wk-show-plugins', shown === 'plugins')
    if (shown === 'plugins') mountWorkPlugins()
    if (!wasFile && shown === 'file') wkEdRestoreScroll()
    renderTopbar()
    syncSideBrowserScope()
    applyWkEdInput()
    saveWork()
  }
