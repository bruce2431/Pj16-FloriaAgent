// 插件卡（管理视图「插件」tab）——薄的壳：分类切换、列表/详情路由、卡注册。
// 四个类各自成件：插件/技能 → kind-plugins.js、应用 → kind-apps.js、模型 → models-view.js。
// 结构/样式一律走 @floria/web 的 mgr 组件族；本件不写任何类的列表、详情或启停逻辑。
// 2026-10-01 卡片化：自 sidebar/mgr.js 迁出；2026-12-09 增「模型」类并把整卡按类拆件。

import { MgrUI } from '../../../core/mgr-ui.js'
import { state } from '../../../engine/state.js'
import { saveMgrView } from '../../../core/storage.js'
import { registerCard } from '../../../engine/registry.js'
import { cardBus } from '../../../engine/card-bus.js'
import { navigate } from '../../../chat/route.js'
import { pluginsKind } from './kind-plugins.js'
import { appsKind } from './kind-apps.js'
import { modelsKind } from './models-view.js'
import { agentsKind, commandsKind, hooksKind, mcpKind, cronKind } from './kind-config.js'
/* @module views/cards/plugins/plugins-card.js */

  // 顶层八类；插件与技能共用一件（kind 由 state.mgrView.kind 决定），
  // 子代理/命令/钩子/MCP 共用只读配置件（kind-config.js）。
  const KINDS = [
    { id: 'plugins', label: '插件', mod: pluginsKind },
    { id: 'skills', label: '技能', mod: pluginsKind },
    { id: 'agents', label: '子代理', mod: agentsKind },
    { id: 'commands', label: '命令', mod: commandsKind },
    { id: 'hooks', label: '钩子', mod: hooksKind },
    { id: 'mcp', label: 'MCP', mod: mcpKind },
    { id: 'cron', label: '定时任务', mod: cronKind },
    { id: 'apps', label: '应用', mod: appsKind },
    { id: 'models', label: '模型', mod: modelsKind },
  ]
  const modOf = (kind) => (KINDS.find((k) => k.id === kind) || KINDS[0]).mod

  let MGR_DETAIL = null // { kind, key }；卡内详情瞬态，不落盘
  let PLUGINS_CTX = null
  let PLUGINS_BODY = null

  // 类模块的宿主接缝：单个 H 贯穿列表、详情与启停回调。
  const H = {
    openDetail(key) {
      const kind = state.mgrView.kind
      const mod = modOf(kind)
      if (mod.open) mod.open(key)
      MGR_DETAIL = { kind, key }
      H.rerender()
    },
    grid() { renderMgrGrid() },
    rerender() { if (PLUGINS_CTX) PLUGINS_CTX.rerender() },
    inDetail() { return !!MGR_DETAIL },
    back() { MGR_DETAIL = null; H.rerender() },
  }

  const pluginsCardDef = {
    id: 'plugins', title: '插件', tip: '插件 / 技能 / 应用 / 模型', icon: 'dshPlugin', tab: true,
    mount(body, ctx) { PLUGINS_CTX = ctx; PLUGINS_BODY = body; renderMgrPlugins(body, ctx) },
    refresh() { renderMgrGrid() },
    deactivate() { if (modelsKind.deactivate) modelsKind.deactivate() },
  }
  registerCard(pluginsCardDef)

  // 卡公开 API（@ 插件/技能 chip 的跳转落点）
  cardBus.registerInlineCard({
    instanceId: 'floria-plugins',
    ns: 'floria-plugins',
    cmds: ['openDetail'],
    handlers: { openDetail: (a) => openPluginDetailByName(a && a.name) },
  })

  // 完成信号 = 清单落地；先落视图态再导航（route 会按持久化态重建）。
  async function openPluginDetailByName(name) {
    const n = String(name || '').trim()
    if (!n) throw new Error('缺少插件名称')
    await pluginsKind.ensure()
    const hit = pluginsKind.findEntry(n)
    if (!hit) throw new Error('未找到插件/技能：' + n)
    state.mgrView.kind = hit.kind
    state.mgrView.q = ''
    saveMgrView()
    MGR_DETAIL = { kind: hit.kind, key: n }
    if (state.mgr !== 'plugins') navigate('#mgr/plugins')
    H.rerender()
    return { kind: hit.kind, name: n }
  }

  // 列表壳：分类条 + 标题 + 搜索（可带类自己的右上动作）+ 网格。
  // 网格数据与回调由类模块的 gridOpts 展开进 browse，网格首渲即带条目。
  function renderMgrPlugins(body, ctx) {
    if (MGR_DETAIL) return renderMgrDetail(body, ctx)
    const v = state.mgrView
    const mod = modOf(v.kind)
    MgrUI.browse(body, {
      ...mod.gridOpts(v, H),
      kinds: KINDS.map((k) => ({ id: k.id, label: k.label })),
      kind: v.kind,
      title: mod.title(v),
      search: { placeholder: mod.searchPlaceholder(v), value: v.q },
      actionsHtml: mod.actionsHtml ? mod.actionsHtml(v) : undefined,
      onKind(id) { v.kind = id; saveMgrView(); ctx.rerender() },
      onSearch(q) { v.q = q; saveMgrView(); renderMgrGrid() },
      onRetry() { if (mod.retry) mod.retry() },
    })
    if (mod.bindActions) mod.bindActions(body)
    if (mod.ensure) mod.ensure({ body, ctx, grid: renderMgrGrid })
  }

  // 网格局部重渲（类模块的数据/启停回调也走这里）
  function renderMgrGrid() {
    if (MGR_DETAIL || !PLUGINS_BODY) return
    const v = state.mgrView
    MgrUI.grid(PLUGINS_BODY, modOf(v.kind).gridOpts(v, H))
  }

  // 详情：类模块自己渲染；返回 false = 条目已不存在，退回列表
  function renderMgrDetail(body, ctx) {
    if (!MGR_DETAIL) return renderMgrPlugins(body, ctx)
    const mod = modOf(MGR_DETAIL.kind)
    const ok = mod.detail ? mod.detail(body, MGR_DETAIL.key, H) : false
    if (!ok) { MGR_DETAIL = null; renderMgrPlugins(body, ctx) }
  }

export {
  pluginsCardDef,
}
