// Token 消耗热力图接缝（唯一真源 = @floria/web 包的 heatmap 组件；本件只转名，禁在 Floria 内复刻）
/* @module core/heatmap-ui.js */
  if (!window.FloriaWeb) throw new Error('@floria/web 包未加载（/webui/floria-web.iife.js 须先于 app.js）')
  const { tokenHeatmapHtml } = window.FloriaWeb

export {
  tokenHeatmapHtml,
}
