// 插件/技能提及件的图标解析（2026-12-11）：条目自声明 icon 优先，未声明回落通用字形。
// 收口 core/mention-syntax.js 的 setRefIconResolver 注入：chip（消息区/底栏）、「+」工具栏行、
// hero 插件行共用同一判据；管理列表本就直读同一字段，四处因此同源。
// 目录口径与 views/cards/plugins/kind-plugins.js 一致：/gateway/file?label=&path=.claude/<kind>/<k>/
import { iconHtml } from '../core/icon-spec.js'
import { setRefIconResolver } from '../core/mention-syntax.js'
import { MGR, projSkillsOf } from '../sidebar/mgr-data.js'
import { state } from '../engine/state.js'
/* @module feature/mention-icons.js */

  const DIR_OF = { plugin: 'plugins', skill: 'skills' }

  // 按 kind + 名称找条目：便携根清单优先，项目技能次之（与 @ 落地/插件跳转同序）。
  function findItem(kind, name) {
    const key = DIR_OF[kind]
    const n = String(name || '').trim()
    if (!key || !n) return null
    const personal = (MGR && MGR[key] && MGR[key].personal) || []
    const hit = personal.find((x) => x && x.n === n)
    if (hit) return { x: hit, label: '' }
    if (kind === 'skill') {
      const p = projSkillsOf(state.workProj || '').list.find((x) => x && x.n === n)
      if (p) return { x: p, label: state.workProj || '' }
    }
    return null
  }

  // 返回图标 HTML（SVG 表键或 <img>）；条目无声明 → ''（调用方回落通用字形）。
  function mentionIconHtml(kind, name) {
    const hit = findItem(kind, name)
    if (!hit || !hit.x.icon) return ''
    const dir = `.claude/${DIR_OF[kind]}/${hit.x.k || hit.x.n}/`
    const base = `/gateway/file?label=${encodeURIComponent(hit.label)}&path=${encodeURIComponent(dir)}`
    return iconHtml(hit.x.icon, base)
  }

  setRefIconResolver((kind, name) => mentionIconHtml(kind, name))

export {
  mentionIconHtml,
}
