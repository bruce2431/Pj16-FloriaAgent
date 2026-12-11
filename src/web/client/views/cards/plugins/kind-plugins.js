// 插件卡 · 插件 / 技能类
// 列表、启停与详情（含上游仓库行）都在本件；壳（plugins-card.js）只负责分类切换与路由。
// 数据源 = mgr-data 的 MGR[kind].personal；启停 = 目录内 .disabled（POST /gateway/plugins/enable）。

import { MgrUI } from '../../../core/mgr-ui.js'
import { iconHtml } from '../../../core/icon-spec.js'
import { MGR, MGR_ERR, MGR_LOADING, loadMgrData } from '../../../sidebar/mgr-data.js'
import { state } from '../../../engine/state.js'
import { toast } from '../../../core/util.js'
import { apiUrl } from '../../../engine/gateway.js'
import {
  cachedRepoVersion,
  ensureRepoVersion,
  fillVersionRow,
  renderRepoIntro,
  repoRowHtml,
} from '../../../feature/card-repo.js'
/* @module views/cards/plugins/kind-plugins.js */
  // 拼接器把各件拼进同一 IIFE 作用域 → 本件用 IIFE 隔离内部标识符（gridOpts/detail/item 等与兄弟类同名）。
  const pluginsKind = (() => {

  function rows(kind) {
    return (MGR && MGR[kind] && MGR[kind].personal) || []
  }

  // 按名称找条目（插件优先于技能：令牌不区分两者，顺序即语义）
  function findEntry(name) {
    for (const kind of ['plugins', 'skills']) {
      if (rows(kind).some((x) => x && x.n === name)) return { kind }
    }
    return null
  }

  // 条目图标：icon 字段两种形态（内置表键 / 条目目录内相对图片），解析与校验统一走 icon-spec。
  // 目录图片经 /gateway/file 按当前项目 label 读取；未声明 icon 返回空串 → 回落首字色块。
  function iconFor(kind, x) {
    if (!x.icon) return ''
    const dir = `.claude/${kind === 'skills' ? 'skills' : 'plugins'}/${x.k || x.n}/`
    const base = `/gateway/file?label=${encodeURIComponent(state.workProj || '')}&path=${encodeURIComponent(dir)}`
    return iconHtml(x.icon, base)
  }

  // 行：{n 名称, d 描述, v 版本, k 目录名, en 启用态, icon 可选}；行动作位 = 真开关。
  function item(kind, x) {
    const on = x.en !== 0
    return {
      key: x.n,
      name: x.n,
      desc: x.d || '暂无描述',
      icon: iconFor(kind, x) || undefined,
      action: { on, key: x.n, title: on ? '已启用（点击停用）' : '已停用（点击启用）' },
    }
  }

  // 按名称找可启停行；找不到就明说，避免点击看起来毫无反应。
  function findTogglableRow(kind, key) {
    return rows(kind).find((r) => r.n === key && r.k) || null
  }

  // 启停：乐观改本地 en 即时反馈，失败回滚并 toast。
  async function toggle(kind, key, H) {
    const x = findTogglableRow(kind, key)
    if (!x) { toast('未找到该条目（请刷新页面后重试）'); return }
    const next = x.en === 0
    const setEn = (val) => { x.en = val ? 1 : 0 }
    setEn(next ? 1 : 0)
    H.inDetail() ? H.rerender() : H.grid()
    try {
      const res = await fetch(apiUrl('/gateway/plugins/enable'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, name: x.k, enabled: next, label: state.workProj || '' }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d.error || 'HTTP ' + res.status)
      }
    } catch (err) {
      setEn(next ? 0 : 1)
      H.inDetail() ? H.rerender() : H.grid()
      toast('切换失败：' + (err && err.message ? err.message : String(err)))
    }
  }

  function gridOpts(v, H) {
    if (MGR_LOADING) return { loading: '加载真实清单中…' }
    if (MGR_ERR) return { error: { message: MGR_ERR }, onRetry: () => loadMgrData(true) }
    const q = (v.q || '').trim().toLowerCase()
    const src = rows(v.kind)
    const list = q ? src.filter((x) => x.n.toLowerCase().includes(q) || (x.d || '').toLowerCase().includes(q)) : src
    return {
      items: list.map((x) => item(v.kind, x)),
      empty: `没有匹配的${v.kind === 'skills' ? '技能' : '插件'}`,
      onItem: (key) => H.openDetail(key),
      onAction: (key) => toggle(v.kind, key, H),
    }
  }

  function detail(body, key, H) {
    const kind = state.mgrView.kind
    const x = rows(kind).find((r) => r.n === key)
    if (!x) return false
    const isSkill = kind === 'skills'
    const enabled = x.en !== 0
    const repo = x.repo || ''
    const ver = cachedRepoVersion(repo) || x.v || ''
    const sourceLabel = state.workProj ? '项目 ' + state.workProj : '本地已安装'
    const path = `.claude/${isSkill ? 'skills' : 'plugins'}/${x.k || x.n}`
    MgrUI.detail(body, {
      typeLabel: isSkill ? '技能' : '插件',
      name: x.n,
      sub: (isSkill ? '技能' : '插件') + ' · ' + sourceLabel,
      icon: iconFor(kind, x) || undefined,
      color: MgrUI.color(x.n),
      initial: (x.n[0] || '?').toUpperCase(),
      action: { on: enabled, key: x.n, title: enabled ? '已启用（点击停用）' : '已停用（点击启用）' },
      desc: x.d || '',
      info: [
        ['类型', isSkill ? '技能' : '插件'],
        ['来源', sourceLabel],
        ['版本', ver || '—'],
        ['状态', enabled ? '已启用' : '已停用'],
        ['位置', path],
      ],
      extraHtml: repoRowHtml(repo),
      onBack() { H.back() },
      onAction(k) { toggle(kind, k, H) },
      onMounted(host) {
        renderRepoIntro(host, repo, x.d || '', '')
        if (!repo) return
        fillVersionRow(host, repo)
        ensureRepoVersion(repo, () => {
          if (state.mgrView.kind === kind && body.isConnected) fillVersionRow(host, repo)
        })
      },
    })
    return true
  }

  return {
    title: (v) => (v.kind === 'skills' ? '技能' : '插件'),
    searchPlaceholder: (v) => (v.kind === 'skills' ? '搜索技能…' : '搜索插件…'),
    gridOpts,
    detail,
    findEntry,
    ensure: () => loadMgrData(false),
    retry: () => loadMgrData(true),
  }
  })()

export {
  pluginsKind,
}
