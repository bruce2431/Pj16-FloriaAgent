// 侧栏左上角 Token 消耗热力图小件：拉 /gateway/usage-calendar → @floria/web tokenHeatmapHtml 渲染。
// 纯展示（悬停 title 给日期/用量/金额）；点一下在按 token / 按金额着色间切换并记住选择；数据失败保持上一次渲染，不弹提示。
import { apiUrl, needToken } from '../engine/gateway.js'
import { tokenHeatmapHtml } from '../core/heatmap-ui.js'
/* @module sidebar/usage-heat.js */
  const USAGE_HEAT_WEEKS = 15
  const USAGE_HEAT_CELL = 14
  const USAGE_HEAT_REFRESH_MS = 60000
  const USAGE_HEAT_METRIC_KEY = 'floria-usage-heat-metric'
  const USAGE_HEAT_CACHE_KEY = 'floria-usage-heat-cache'
  let usageHeatTimer = 0
  let usageHeatData = null
  let usageHeatMetric = 'tokens'
  try {
    if (localStorage.getItem(USAGE_HEAT_METRIC_KEY) === 'cost') usageHeatMetric = 'cost'
  } catch {
    /* 存储不可用用默认 */
  }

  function renderUsageHeat(data) {
    const host = $('sb-usage')
    if (!host || !data || typeof data.days !== 'object') return
    usageHeatData = data
    host.innerHTML = tokenHeatmapHtml(data.days, {
      weeks: USAGE_HEAT_WEEKS,
      cell: USAGE_HEAT_CELL,
      gap: 1,
      title: '',
      currency: data.currency || '¥',
      legend: false,
      fluid: true,
      total: false,
      metric: usageHeatMetric,
    })
    try {
      sessionStorage.setItem(USAGE_HEAT_CACHE_KEY, JSON.stringify(data))
    } catch {
      /* 存储不可用不缓存 */
    }
  }

  function toggleUsageHeatMetric() {
    usageHeatMetric = usageHeatMetric === 'cost' ? 'tokens' : 'cost'
    try {
      localStorage.setItem(USAGE_HEAT_METRIC_KEY, usageHeatMetric)
    } catch {
      /* 存储不可用不持久化 */
    }
    if (usageHeatData) renderUsageHeat(usageHeatData)
  }

  async function loadUsageHeat() {
    if (needToken()) return
    try {
      const res = await fetch(apiUrl('/gateway/usage-calendar'))
      if (!res.ok) return
      const data = await res.json().catch(() => null)
      if (data && typeof data.days === 'object') renderUsageHeat(data)
    } catch {
      /* 离线/失败保持上一次渲染 */
    }
  }

  function initUsageHeat() {
    const host = $('sb-usage')
    if (host && host.dataset.metricBound !== '1') {
      host.dataset.metricBound = '1'
      host.addEventListener('click', toggleUsageHeatMetric)
    }
    try {
      const cached = sessionStorage.getItem(USAGE_HEAT_CACHE_KEY)
      if (cached) renderUsageHeat(JSON.parse(cached))
    } catch {
      /* 无缓存/坏缓存忽略，等拉取 */
    }
    loadUsageHeat()
    clearInterval(usageHeatTimer)
    usageHeatTimer = setInterval(() => {
      if (document.visibilityState === 'visible') loadUsageHeat()
    }, USAGE_HEAT_REFRESH_MS)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') loadUsageHeat()
    })
  }

export {
  loadUsageHeat,
  initUsageHeat,
}
