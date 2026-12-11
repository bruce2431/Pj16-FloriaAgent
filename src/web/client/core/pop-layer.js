// 弹窗层（2026-12-10 用户定案）：全部浮动弹层（下拉 / 行菜单 / 浮窗 / 浮起克隆）的唯一挂载点。
// 层 = 次高层（#pop-layer，z-index 200）；中央弹窗（搜索 / 重命名 / 下载 / 资料库 / 大图 / 模型弹窗）
// 走 z≥1000 恒在其上。弹层统一用 popLayer() 取代 document.body.appendChild。
/* @module core/pop-layer.js */

function popLayer() {
  const el = document.getElementById('pop-layer')
  return el || document.body
}

export { popLayer }
