// 界面状态纯数据：无依赖的对象字面量，供任意层读写。
// 唯一手改处，web/app.js 为生成物。

/* @module core/ui-state.js */
  // ---------- 状态 ----------
  // currentHash 无会话态 = ''（与 recent.js firstSendHash 同一表示，禁止再引入 null）：乐观项
  // pendingUserMsgs.hash 的「未归属」判定（p.hash === ''）依赖此约定。
  // panelOpen = 侧栏**此刻可见**（含左缘悬停预览式唤出）；panelPinned = 侧栏**被主动打开**。
  const state = { mode: 'list', pt: 'projects', panelOpen: false, panelPinned: false, currentHash: '', mgr: null, preview: null, previewMounted: null, newProject: null, mgrView: { kind: 'plugins', q: '' },
    // projects = /gateway/sessions 的 groups（全部项目，含无会话者）；
    // workProj = 当前项目 label（= 槽键，见 workSlots）；workFile = 打开的文件（项目内相对路径）；
    // sessionProject = 当前路由会话所属项目（全局会话 = ''），供项目槽 activeChat 归属判定。
    projects: [], workspace: '', workProj: '', workFile: '', sessionProject: '',
    // wkMainTab = 主区当前态：'chat' 会话 / 'file' 编辑区 / 'plugins' 项目插件页，同时只显一个。
    wkMainTab: 'chat',
    // wkChats = 顶栏打开的聊天 tab 开放集：条目 = 会话 hash。
    wkChats: [],
    // wkFiles = 顶栏打开的文件 tab 开放集：条目 = 项目内相对 POSIX 路径。
    // 激活项 = 单值 state.workFile。增唯一口 = work-layout.js wkEnsureFileTab；删/切换 = work-editor.js closeWkFile。
    wkFiles: [],
    // wkPins = 最近列表置顶集（会话 hash 数组）；全局，不按项目分槽。
    wkPins: [],
    // sbTab = 侧栏内容区当前页：'chats' 会话列表 / 'files' 文件树（同一区域互斥显示）。
    sbTab: 'chats',
    // ---------- 项目槽 ----------
    // workSlots: <项目 label> → 该项目的一整套界面状态（键 = WORK_SLOT_DEF，sidebar/work-state.js）。
    // 同名 live 字段 = 当前项目槽的活视图：切项目 = stash 旧槽 → 换 workProj → load 新槽。
    // 语境唯一源 = getWorkContext()；顶栏显示什么 = getWorkSurfaceProjection()。
    workSlots: {},
    // workSlotKey = live 字段当前镜像的那一槽的键。不变量：workSlotKey === workProj。
    workSlotKey: '' }

export { state }
