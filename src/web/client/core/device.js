// 设备能力与 iOS/触屏兼容唯一真源（设备判定 / 可视视口底 / 触摸滚动持有 / 页面缩放锁）
// 2026-12-09 自各模块抽离：判定分散在多处会漂移，本文件是唯一实现；consumers 一律 import 此处。

/* @module core/device.js */
  // iPadOS Safari 桌面模式 UA 与 macOS 全同（无 iPad 字样），网关按 UA 判设备恒显示 Mac——
  // iPad 判定只能前端做（MacIntel + 多点触控）。
  const isIpadDesktopMode = () =>
    navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  const deviceHint = () => (isIpadDesktopMode() ? 'iPad' : '')

  // 纯触屏设备（iPad/iPhone Safari）：打开弹层时不得程序化聚焦输入框——iOS 会因此弹出系统键盘。
  // 注意 iPad 桌面模式报 hover:hover，本判据只覆盖手机会报的 hover:none + 粗指针。
  const isTouch = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches

  // 真触屏判定：hover:none（手机）或 MacIntel+多点触控（iPad 桌面模式骗过 hover:none）→ body.touch。
  // CSS「hover 才显」规则在 iPad 上会触发「首击只应用 hover 吞 click」，须由 body.touch 恒显覆盖。
  const IS_TOUCH_DEVICE =
    window.matchMedia('(hover: none)').matches || isIpadDesktopMode()
  if (IS_TOUCH_DEVICE) document.body.classList.add('touch')

  // 可视视口底（键盘上沿）：innerHeight 是布局视口，软键盘在场不缩，按它 clamp 浮层会落进键盘后。
  const viewportBottom = () => {
    const vv = window.visualViewport
    return vv ? vv.offsetTop + vv.height : window.innerHeight
  }

  // 触摸滚动持有：WebKit 触摸滚动基准在手势中若被程序改动 scrollHeight 会断裂（iPad「滑动就死」）。
  // 持有期 = 触摸起手到抬手；拖拽过（>6px）则含惯性滚动，末次 scroll 静默 500ms 后才结算。
  // tap（位移 ≤6px）不算滚动操作，抬手即释放。
  const TOUCH_SCROLL_SLOP = 6
  const TOUCH_INERTIA_MS = 500
  function bindTouchScrollHold(el, { onHold, onSettled, onUserScroll } = {}) {
    let holding = false
    let releaseT = null
    let y0 = 0
    let y = 0
    const setHold = (v) => {
      if (holding === v) return
      holding = v
      if (onHold) onHold(v)
    }
    const settle = () => {
      if (releaseT) clearTimeout(releaseT)
      releaseT = setTimeout(() => {
        releaseT = null
        setHold(false)
        if (onSettled) onSettled()
      }, TOUCH_INERTIA_MS)
    }
    el.addEventListener('touchstart', (e) => {
      if (releaseT) { clearTimeout(releaseT); releaseT = null }
      setHold(true)
      y0 = y = e.touches[0] ? e.touches[0].clientY : 0
    }, { passive: true })
    el.addEventListener('touchmove', (e) => {
      y = e.touches[0] ? e.touches[0].clientY : y
    }, { passive: true })
    el.addEventListener('touchend', () => {
      if (!holding) return
      if (Math.abs(y - y0) > TOUCH_SCROLL_SLOP) settle()
      else setHold(false)
    }, { passive: true })
    el.addEventListener('touchcancel', () => { if (holding) settle() }, { passive: true })
    el.addEventListener('scroll', () => {
      if (holding) {
        if (releaseT) settle() // touchend 后惯性滚动：续期静默窗
        return
      }
      if (onUserScroll) onUserScroll()
    })
    return {
      holding: () => holding,
      // 视图级退出（切会话/回首页）：撤销未结算的惯性窗，避免旧手势在 new 会话上误置 yielded
      reset: () => {
        if (releaseT) { clearTimeout(releaseT); releaseT = null }
        setHold(false)
      },
    }
  }

  // 禁止双指缩放（唯一实现，仅本文件自调）：iOS Safari 忽略 viewport 的 user-scalable，
  // 须拦 gesture 事件与双指 touchmove；桌面触控板 pinch 以 ctrl+wheel 送达，同样拦截。
  function lockPageZoom() {
    const stop = (e) => e.preventDefault()
    document.addEventListener('gesturestart', stop, { passive: false })
    document.addEventListener('gesturechange', stop, { passive: false })
    document.addEventListener('gestureend', stop, { passive: false })
    document.addEventListener('touchmove', (e) => {
      if (e.touches.length > 1) e.preventDefault()
    }, { passive: false })
    window.addEventListener('wheel', (e) => {
      if (e.ctrlKey) e.preventDefault()
    }, { passive: false })
  }
  lockPageZoom()

export {
  IS_TOUCH_DEVICE,
  bindTouchScrollHold,
  deviceHint,
  isTouch,
  viewportBottom,
}
