// 主区顶栏 tab 条渲染（唯一渲染口）。（符号经单 IIFE 共享作用域可见）
/* @module sidebar/work/work-preview.js */

  // 顶栏 tab 条：[聊天胶囊 × N] [文件 pill × N]。插件页不经顶栏入口，仅由 @ 插件/技能跳转进入。
  // 聊天胶囊 = 开放集 state.wkChats 一条一枚，命名用会话标题；文件 pill = 开放集 state.wkFiles 一条一枚，
  // 命名用项目内相对路径（超宽从左侧截断）；插件胶囊 = 项目插件页。
  // active 与主区显示同源（wkShownTab）：聊天 = 路由命中项、文件 = state.workFile、插件 = 插件态。
  function renderTopbar() {
    const box = $('chat-tb-tabs')
    if (!box) return
    const shown = wkShownTab()
    const active = wkActiveKey()
    const parts = []
    for (const key of state.wkChats) {
      const name = esc(wkTabName(key))
      // 会话状态点与侧栏同口径：busy=绿 · waiting=橘 · idle=红 · 无=透明
      const st = (key === WK_NEW_TAB ? null : (findSession(key) || {}).state)
      const dotCls = st === 'busy' ? ' st-busy' : st === 'waiting' ? ' st-ask' : st === 'idle' ? ' st-wait' : ''
      parts.push(`<button class="wk-tb-pill${shown === 'chat' && key === active ? ' on' : ''}" data-wkchat="${esc(key)}" title="${name}"><span class="dot${dotCls}"></span><span class="wk-tb-name">${name}</span><span class="wk-tb-x" title="关闭">×</span></button>`)
    }
    for (const p of state.wkFiles) {
      const on = shown === 'file' && p === state.workFile ? ' on' : ''
      const full = esc(p)
      parts.push(`<button class="wk-tb-pill${on}" data-wkftab="${full}" title="${full}"><span class="wk-tb-ico">${fileIcon(p)}</span><span class="wk-tb-name">${full}</span><span class="wk-tb-x" title="关闭">×</span></button>`)
    }
    const html = parts.join('')
    if (box.innerHTML !== html) box.innerHTML = html
  }
