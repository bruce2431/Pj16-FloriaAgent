// 基础工具（HTML 转义 / toast / 设备判定 / 新会话落项目）（2026-10-07 自 engine/state.js 拆出；唯一手改处，web/app.js 为生成物）

import { ALL, state } from './ui-state.js'
/* @module core/util.js */
  // ---------- 工具 ----------
  // 一元素一所有者：本模块自持 #toast 句柄（原取 engine/state.js ⇒ core→engine 逆向边）。
  const toastEl = $('toast')
  let timer = null

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  // esc 的逆（整体 esc 一次后再还原原始文本用）。&amp; 必须最后解（防 `&amp;lt;` 二次解码）。
  const unesc = (s) =>
    String(s ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')


/* @module core/util.js #2 */
  function toast(msg) {
    toastEl.textContent = msg
    toastEl.hidden = false
    clearTimeout(timer)
    timer = setTimeout(() => (toastEl.hidden = true), 2600)
  }

  // 临时项目 = 根级时间戳任务区（`<YYYYMMDDHHMMSS>-名称`，后端 findProjects 一并产出为 scope='project'）。
  // 它不承载自有会话与预览：work 模式下聊天列表展示**全局根散装会话**、右缘抽屉把手不渲染、新建会话也落
  // 全局根（2026-10-30 用户定案）。判据只认 label 形态这一条，不新增 scope 值。
  const TEMP_PROJ_RE = /^\d{8,14}-/
  const isTempProjLabel = (label) => TEMP_PROJ_RE.test(label || '')

  // 会话的项目归属（chat 侧栏唯一判据，2026-11-06 用户定案）：临时项目 label 下的会话按**全局根**对待（''）。
  // 根级时间戳任务区只是 work 的文件树入口，不是可归属的会话项目——chat 侧栏不识别它、也不显示项目标签；
  // work 侧栏与顶栏项目选择器不走本函数（那里临时项目仍需可选）。
  const sessionProjLabel = (s) =>
    s && s.projectScope === 'project' && s.projectLabel && !isTempProjLabel(s.projectLabel) ? s.projectLabel : ''

  // 会话是否属于某工作项目的辖内（work 侧唯一判据）：临时项目（根级时间戳任务区）的在辖会话 =
  // 全局根散装会话（它不承载自有会话）；普通项目 = projectLabel 命中。
  const sessionInWork = (s, workProj) =>
    isTempProjLabel(workProj) ? !!s && s.projectScope === 'global' : !!s && s.projectLabel === workProj

  // 新会话的落项目（唯一真源）：底栏项目选择器显式选定的目标（state.newProject，null = 未选）
  // 优先；未选则回退当前项目 state.workProj（侧栏项目选择器的筛选目标）。所有建会话/上传的
  // 落项目判定都读本函数。临时项目例外：返回空串（= 全局根），否则新会话带临时项目 label，
  // 会从「展示全局会话」的列表里消失。
  // 当前项目口径唯一真源：显式工作项目优先，未绑槽时回退当前路由会话所属项目。
  function activeWorkLabel() {
    return state.workProj || state.sessionProject || ''
  }

  function newSessionProject() {
    const label = state.newProject != null ? state.newProject : state.workProj
    if (!label) return null
    return isTempProjLabel(label) ? '' : label
  }

  // 底栏目标项目唯一写口：'' = 显式选「全局（默认）」，与 null = 未选（回退 workProj）区分。
  function setNewSessionProject(label) {
    state.newProject = label || ''
  }

  // 项目列表（唯一定义）：state.projects 的 scope==='project' 组，按该项目最近一次会话时间
  // 降序（updatedAt，缺省 createdAt）；无会话项目保持 findProjects 枚举序。
  // 侧栏顶栏选择器与底栏 hero 项目弹层共用本函数，禁止各写一套排序。
  function sortedProjects() {
    const at = new Map()
    for (const s of ALL) {
      const label = s.projectLabel
      if (!label) continue
      const t = s.updatedAt || s.createdAt || 0
      if (!(at.get(label) >= t)) at.set(label, t)
    }
    return (state.projects || [])
      .filter((g) => g && g.label && g.scope === 'project')
      .sort((a, b) => (at.get(b.label) || 0) - (at.get(a.label) || 0))
  }

  // 手机端（≤720px）：侧栏为全屏抽屉，选择会话后自动收起
  const isMobile = () => window.matchMedia('(max-width: 720px)').matches
  // 纯触屏判定（isTouch）见 core/device.js：iOS 弹键盘时不得程序化聚焦输入框。

  // 中央弹窗液态玻璃壳（window.FloriaGlassDialog，SubPj5 包产物）：缺失即抛错。
  function glassDialog() {
    const api = window.FloriaGlassDialog
    if (!api || typeof api.open !== 'function') throw new Error('FloriaGlassDialog 未加载')
    return api
  }

  // 液态玻璃菜单族（window.FloriaGlassMenus，SubPj5 包产物）：右键菜单 / 低栏三入口 / 项目选择器。
  function glassMenus() {
    const api = window.FloriaGlassMenus
    if (!api || typeof api.openContextMenu !== 'function') throw new Error('FloriaGlassMenus 未加载')
    return api
  }

export {
  activeWorkLabel,
  esc,
  glassDialog,
  glassMenus,
  isMobile,
  isTempProjLabel,
  newSessionProject,
  sessionInWork,
  sessionProjLabel,
  setNewSessionProject,
  sortedProjects,
  toast,
  unesc,
}
