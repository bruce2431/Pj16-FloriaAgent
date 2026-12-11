// 插件卡 · 应用类（工作区根 .claude/preview 申报的界面单元）
// 列表、启停与详情都在本件；图标走应用自己的申报（表键或目录内相对图片）。
// 启停 = 卡目录 .disabled（setAppEnabled → POST /gateway/preview-cards/enable）。

import { iconBaseFor, iconHtml } from '../../../core/icon-spec.js'
import { MgrUI } from '../../../core/mgr-ui.js'
import { appCatalog, globalLabel, isAppEnabled, setAppEnabled } from '../../../engine/ext-runtime.js'
import { toast } from '../../../core/util.js'
import { cachedRepoVersion, ensureRepoVersion, fillVersionRow, renderRepoIntro, repoRowHtml } from '../../../feature/card-repo.js'
/* @module views/cards/plugins/kind-apps.js */
  // IIFE 隔离内部标识符（与兄弟类同名：gridOpts/detail/item/toggle）。
  const appsKind = (() => {

  // 应用卡片：动作位是真开关；图标 = 应用自己申报的 icon，不按 id 上色块、不取标题首字。
  function appIcon(a) {
    return iconHtml(a.icon, iconBaseFor(globalLabel(), a.path))
  }
  function item(a) {
    const on = isAppEnabled(a.id)
    return {
      key: a.id,
      name: a.title,
      desc: a.path,
      icon: appIcon(a),
      action: { on, key: a.id, title: on ? '已启用（点击停用）' : '未启用（点击启用）' },
    }
  }

  // 落盘归网关，回来后按服务端真值重渲；失败 toast、按钮保持原态。
  function toggle(key, H) {
    if (!key) return
    setAppEnabled(key, !isAppEnabled(key))
      .then(() => { H.inDetail() ? H.rerender() : H.grid() })
      .catch((e) => toast('切换失败：' + ((e && e.message) || String(e))))
  }

  function gridOpts(v, H) {
    const q = (v.q || '').trim().toLowerCase()
    const list = appCatalog().filter((a) => !q || a.title.toLowerCase().includes(q) || a.id.toLowerCase().includes(q))
    return {
      items: list.map(item),
      empty: '没有匹配的应用（工作区根 .claude/preview/preview.json 未申报应用）',
      onItem: (key) => H.openDetail(key),
      onAction: (key) => toggle(key, H),
    }
  }

  function detail(body, key, H) {
    const a = appCatalog().find((x) => x.id === key)
    if (!a) return false
    const on = isAppEnabled(a.id)
    const repo = a.repo || ''
    MgrUI.detail(body, {
      typeLabel: '应用',
      name: a.title,
      sub: '应用',
      icon: appIcon(a),
      color: MgrUI.color(a.id),
      initial: (a.title[0] || '?').toUpperCase(),
      action: { on, key: a.id, title: on ? '已启用（点击停用）' : '未启用（点击启用）' },
      desc: '',
      info: [['类型', '应用'], ['版本', cachedRepoVersion(repo) || '—']],
      extraHtml: repoRowHtml(repo),
      onBack() { H.back() },
      onAction(k) { toggle(k, H) },
      onMounted(host) {
        renderRepoIntro(host, repo, '', '')
        if (!repo) return
        fillVersionRow(host, repo)
        ensureRepoVersion(repo, () => { if (body.isConnected) fillVersionRow(host, repo) })
      },
    })
    return true
  }

  return {
    title: () => '应用',
    searchPlaceholder: () => '搜索应用…',
    gridOpts,
    detail,
    retry: () => {},
  }
  })()

export {
  appsKind,
}
