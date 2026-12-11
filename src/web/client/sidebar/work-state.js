// 项目槽的缺省值：work 领域默认值，归 feature 层（sidebar），不进 core。
// 唯一手改处，web/app.js 为生成物。

/* @module sidebar/work-state.js */
  // 项目槽缺省（新项目 / 无槽时用）。键名 = 槽内键名 = state 上同名 live 字段。
  const WORK_SLOT_DEF = {
    wkMainTab: 'chat',     // 主区：'chat' 会话 / 'file' 编辑区 / 'plugins' 项目插件页
    wkChats: [],           // 顶栏聊天胶囊开放集（会话 hash）
    wkFiles: [],           // 顶栏文件 pill 开放集（项目内相对 POSIX 路径）
    // 该项目切换前停在哪个会话（'' = 无活动会话）。槽专属字段，无同名 live 字段——
    // 活动会话真源 = 路由 state.currentHash，本键只在 stash 时记下，供切回时恢复（switchWorkProject 返回）。
    activeChat: '',
    workFile: '',          // 当前打开的文件（项目内相对路径）
  }

export { WORK_SLOT_DEF }
