// 侧栏文件工作区 + 主区编辑区（2026-09-25，参考 Prism；唯一手改处，web/app.js 为生成物）

import { ALL, chatArea, sessionCard, state } from '../engine/state.js'
import { findSession } from '../engine/sessions.js'
import { sessionInWork } from '../core/util.js'
import { saveWork } from '../core/storage.js'
/* @module sidebar/work.js */
  // ---------- 工作区 ----------
  // 状态源 = state.projects / workspace / workProj / workFile / wkMainTab / wkChats / wkFiles / workSlots
  // （localStorage floria-ui-v1 持久化，见 saveWork/loadWork）。切项目时由 work-context.js
  // switchWorkProject 换槽。
  // 数据源全部是现成端点，本模块零后端改动：
  //   项目列表 → /gateway/sessions 的 groups（sessions.js 顺带存进 state.projects）
  //   文件树   → GET /gateway/project?label=  的 files（walkProjectTree，无固定深度 / 每层 200 / 总预算 8000）
  //   单文件   → GET /gateway/file?label=&path=（原始字节，带路径穿越防护 + 4MB 上限）
  // 主区三态：#session-card（聊天）/ #work-editor（文件）/ #wk-plugins-pane（项目插件），
  // 顶栏 #chat-tb-tabs 渲聊天胶囊 + 文件 pill + 插件胶囊。不变量 = 三态至少一个在场，判定点 applyPanes。

  const IMG_EXT = /\.(png|jpe?g|webp|gif|svg|bmp|ico|avif)$/i
  const MD_EXT = /\.(md|markdown)$/i
  const WK_SAVE_MS = 1000 // 编辑区自动保存去抖（停止输入后多久落盘）
  const WK_AUTOSAVE = false // 自动保存开关：停用，仅 Ctrl+S 手动落盘
  // 空路由（currentHash ''）的**激活哨兵键**：只用于「当前激活哪一项」的判定，绝不进入 state.wkChats。
  const WK_NEW_TAB = 'new'
  let wkTree = null        // 当前项目文件树（/gateway/project 的 files）；null = 未加载
  let wkLoading = false
  let wkErr = ''
  const wkOpen = new Set() // 已展开目录（项目内相对路径）
  let edSeq = 0            // 编辑区读取序号：快速连点文件时丢弃迟到的旧响应

  // 当前项目的会话辖内判定：临时项目（根级时间戳任务区）的在辖会话 = 全局根散装会话；
  // 普通项目 = projectLabel 命中。查无此会话（列表未拉/刷新中）不判——「未知」≠「别的项目」。
  function workScopeOk(hash) {
    if (!state.workProj || !hash) return true
    const s = findSession(hash)
    if (!s) return true
    return sessionInWork(s, state.workProj)
  }

export {
  applyPanes,
  ensureWork,
  initWork,
  renderTopbar,
  selectProject,
  setCurrentProject,
  syncOpenTabs,
  workScopeOk,
}
