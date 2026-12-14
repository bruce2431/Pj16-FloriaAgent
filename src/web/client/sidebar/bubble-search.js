// 气泡弹层 + 搜索覆盖层（2026-09-10 web-src 模块化切割自 app.js v287；唯一手改处，web/app.js 为生成物）

import { navigate } from '../chat/route.js'
import { I } from '../core/icons.js'
import { hashOf, sorted } from '../engine/sessions.js'
import { bubblePop, overlay, sInput, state } from '../engine/state.js'
import { activeWorkLabel, esc, isMobile, sessionInWork, sessionProjLabel } from '../core/util.js'
import { setPanel, itemHtml } from './recent.js'
/* @module sidebar/bubble-search.js */
  // ---------- 气泡弹层 ----------
  function renderBubble() {
    const rows = sorted().filter((s) => !state.workProj || sessionInWork(s, state.workProj))
    bubblePop.innerHTML = '<div class="b-head">最近会话</div>' + rows.slice(0, 5).map(itemHtml).join('')
    bubblePop.querySelectorAll('.sess-item').forEach((b) =>
      b.addEventListener('click', () => {
        navigate('#/' + encodeURIComponent(b.dataset.hash))
        bubblePop.classList.remove('show')
        if (isMobile()) setPanel(false)
      }),
    )
  }

  // ---------- 搜索覆盖层 ----------
  // 顶栏 🔍 → 本覆盖层：全部会话 + 当前项目文件（点文件 = openWorkFile 进编辑区）。
  // 弹窗本体（#search-overlay / renderSearch）只有一份实现。
  function openSearch() {
    overlay.classList.add('show')
    sInput.value = ''
    sInput.placeholder = activeWorkLabel() ? '搜索全部对话与当前项目文件…' : '搜索全部对话…'
    renderSearch()
    // 文件面的数据源是当前项目文件树（wkTree）；未加载则拉一次后重渲
    if (state.workProj && !wkTree) loadProjectTree(state.workProj).then(renderSearch)
    setTimeout(() => sInput.focus(), 30)
  }
  // 文件树拍平成「项目内相对路径」；目录只用于拼前缀，q 命中 = 整条路径含子串
  function wkFilePaths(nodes, prefix, q) {
    const out = []
    for (const n of nodes || []) {
      const p = prefix ? `${prefix}/${n.name}` : n.name
      if (n.type === 'dir') out.push(...wkFilePaths(n.children, p, q))
      else if (!q || p.toLowerCase().includes(q)) out.push(p)
    }
    return out
  }
  function renderSearch() {
    const q = sInput.value.trim().toLowerCase()
    const rows = sorted().filter(
      (s) => !q || s.title.toLowerCase().includes(q) || (s.projectLabel || '').toLowerCase().includes(q),
    )
    const sessHtml = rows
      .map((s) => {
        const pl = sessionProjLabel(s)
        const prj = pl ? `<span class="s-prj">${esc(pl)}</span>` : ''
        return `<div class="s-row" data-hash="${esc(hashOf(s))}"><span class="s-ico">${I.msg}</span><span class="st">${esc(s.title)}</span>${prj}</div>`
      })
      .join('')
    const files = activeWorkLabel() ? wkFilePaths(wkTree, '', q) : []
    const filesHtml = files
      .map((p) => `<div class="s-row" data-wkfile="${esc(p)}"><span class="s-ico">${I.dshFile}</span><span class="st">${esc(p)}</span></div>`)
      .join('')
    const hasFiles = !!filesHtml
    const html =
      (sessHtml ? (hasFiles ? '<div class="s-sec">会话</div>' : '') + sessHtml : '') +
      (hasFiles ? '<div class="s-sec">文件</div>' + filesHtml : '')
    $('search-results').innerHTML =
      html || `<div class="no-hit">没有匹配的会话${activeWorkLabel() ? '或文件' : ''}</div>`
    $('search-results').querySelectorAll('.s-row').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.dataset.wkfile) openWorkFile(b.dataset.wkfile)
        else navigate('#/' + encodeURIComponent(b.dataset.hash))
        overlay.classList.remove('show')
        if (isMobile()) setPanel(false)
      }),
    )
  }

export {
  openSearch,
  renderBubble,
  renderSearch,
}
