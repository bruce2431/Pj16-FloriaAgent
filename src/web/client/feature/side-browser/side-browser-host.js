// 侧边浏览器宿主：把 GUI 形态的浏览器挂到 #side-browser（#chat-area 右列），并注册 inline 卡。
//   · GUI 形态组件在同目录 side-browser.js（FloriaSideBrowser），结构/配色对照 SubPj6-FloriaGUI；
//   · 挂载 #side-browser，仅 chat 模式可见（applySbMode 调 syncSideBrowserMode）；
//   · 注册 inline 卡 instanceId=floria-side-browser：open/load/page 等命令经 cardBus 暴露给 @ 提及派发器；
//   · Config/tabs.json 的内部页声明由组件自读，宿主只给 configUrl；
//   · 输入栏 #browser-btn 开合浏览器。
import { cardBus } from '../engine/card-bus.js'
import { state } from '../engine/state.js'
import { I } from '../core/icons.js'
/* @module feature/side-browser/side-browser-host.js */

  const SIDE_BROWSER_INSTANCE = 'floria-side-browser'
  let sideBrowserCtl = null

  function sideBrowserBox() {
    return document.getElementById('side-browser')
  }

  function syncBrowserButton() {
    const btn = document.getElementById('browser-btn')
    if (!btn || !sideBrowserCtl) return
    const on = sideBrowserCtl.isOpen()
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-pressed', String(on))
    btn.title = on ? '收起侧边浏览器' : '侧边浏览器'
  }

  // 仅 chat 模式在场：work 模式的右栏/下沉区有自己的卡，不叠加侧边浏览器。
  function syncSideBrowserMode(workOn) {
    if (sideBrowserCtl) sideBrowserCtl.setSuppressed(!!workOn)
  }

  function initSideBrowser() {
    const box = sideBrowserBox()
    if (!box || sideBrowserCtl || typeof FloriaSideBrowser === 'undefined') return
    sideBrowserCtl = FloriaSideBrowser.mount(box, {
      ns: SIDE_BROWSER_INSTANCE,
      appOrigin: location.origin,
      configUrl: '/browser/Config/tabs.json',
      onChange: syncBrowserButton,
    })
    const invoke = (cmd) => (args) => sideBrowserCtl.dispatch(cmd, args).then((r) => {
      if (r && r.ok === false) throw new Error(r.error || '命令失败')
      return r
    })
    cardBus.registerInlineCard({
      instanceId: SIDE_BROWSER_INSTANCE,
      ns: SIDE_BROWSER_INSTANCE,
      cmds: ['open', 'load', 'page', 'back', 'forward', 'reload', 'close', 'state', 'locate'],
      handlers: {
        open: invoke('open'),
        load: invoke('load'),
        page: invoke('page'),
        back: invoke('back'),
        forward: invoke('forward'),
        reload: invoke('reload'),
        close: invoke('close'),
        state: () => sideBrowserCtl.state(),
        locate: () => sideBrowserCtl.locate(),
      },
    })
    const btn = document.getElementById('browser-btn')
    if (btn) {
      btn.innerHTML = I.web
      btn.addEventListener('click', () => {
        sideBrowserCtl.toggle()
        syncBrowserButton()
      })
    }
    syncBrowserButton()
    syncSideBrowserMode(state.sbMode === 'work')
  }
