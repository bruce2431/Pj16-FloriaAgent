// 用量按钮/明细面板 + token/时刻格式化 + 剪贴板写入
import { esc } from '../../core/util.js'
import { modelProviderOf } from '../../sidebar/mgr-data.js'
import { usageMeterEl, usageBtnEl, usagePanelEl } from '../../engine/state.js'
/* @module chat/messages/usage.js */
  // ---- 消息复制按钮（2026-08-21 移植 DSH MessageIconActions：28px 圆形图标钮，copy → check 1s 反馈。
  // path 取自 ui-primitives/icons IconCopyOutline16；成功对勾复用 I.dshCheck）----
  const ICON_COPY = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.14929 4.02032C7.11197 4.02032 7.87983 4.02016 8.49597 4.07598C9.12128 4.13269 9.65792 4.25188 10.1415 4.53106C10.7202 4.8653 11.2008 5.3459 11.535 5.92462C11.8142 6.40818 11.9334 6.94481 11.9901 7.57012C12.0459 8.18625 12.0458 8.95419 12.0458 9.9168C12.0458 10.8795 12.0459 11.6473 11.9901 12.2635C11.9334 12.8888 11.8142 13.4254 11.535 13.909C11.2008 14.4877 10.7202 14.9683 10.1415 15.3025C9.65792 15.5817 9.12128 15.7009 8.49597 15.7576C7.87984 15.8134 7.11196 15.8133 6.14929 15.8133C5.18667 15.8133 4.41874 15.8134 3.80261 15.7576C3.1773 15.7009 2.64067 15.5817 2.1571 15.3025C1.5784 14.9683 1.09778 14.4877 0.76355 13.909C0.484366 13.4254 0.365184 12.8888 0.308472 12.2635C0.252649 11.6473 0.252808 10.8795 0.252808 9.9168C0.252808 8.95418 0.252664 8.18625 0.308472 7.57012C0.365184 6.94481 0.484366 6.40818 0.76355 5.92462C1.09777 5.34589 1.57839 4.86529 2.1571 4.53106C2.64067 4.25188 3.1773 4.13269 3.80261 4.07598C4.41874 4.02017 5.18666 4.02032 6.14929 4.02032ZM6.14929 5.37774C5.16181 5.37774 4.46634 5.37761 3.92566 5.42657C3.39434 5.47472 3.07859 5.56574 2.83582 5.70587C2.4632 5.92106 2.15354 6.2307 1.93835 6.60333C1.79823 6.8461 1.70721 7.16185 1.65906 7.69317C1.6101 8.23385 1.61023 8.92933 1.61023 9.9168C1.61023 10.9043 1.61009 11.5998 1.65906 12.1404C1.70721 12.6717 1.79823 12.9875 1.93835 13.2303C2.15356 13.6029 2.46321 13.9126 2.83582 14.1277C3.07859 14.2679 3.39434 14.3589 3.92566 14.407C4.46634 14.456 5.16182 14.4559 6.14929 14.4559C7.13682 14.4559 7.83224 14.456 8.37292 14.407C8.90425 14.3589 9.21999 14.2679 9.46277 14.1277C9.83535 13.9126 10.145 13.6029 10.3602 13.2303C10.5004 12.9875 10.5914 12.6717 10.6395 12.1404C10.6885 11.5998 10.6884 10.9043 10.6884 9.9168C10.6884 8.92934 10.6885 8.23384 10.6395 7.69317C10.5914 7.16185 10.5004 6.8461 10.3602 6.60333C10.1451 6.23071 9.83536 5.92107 9.46277 5.70587C9.21999 5.56574 8.90424 5.47472 8.37292 5.42657C7.83224 5.3776 7.13682 5.37774 6.14929 5.37774ZM9.80164 0.367975C10.7638 0.367975 11.5314 0.36788 12.1473 0.423639C12.7726 0.480307 13.3093 0.598759 13.7928 0.877741C14.3717 1.21192 14.8521 1.69355 15.1864 2.27227C15.4655 2.75574 15.5857 3.29164 15.6425 3.9168C15.6983 4.53301 15.6971 5.3016 15.6971 6.26446V7.82989C15.6971 8.29264 15.6989 8.58993 15.6649 8.84844C15.4668 10.3525 14.401 11.5738 12.9833 11.9988V10.5467C13.6973 10.1903 14.2105 9.49662 14.3192 8.67169C14.3387 8.52347 14.3407 8.3358 14.3407 7.82989V6.26446C14.3407 5.27706 14.3398 4.58149 14.2909 4.04083C14.2428 3.50968 14.1526 3.19372 14.0126 2.95098C13.7974 2.57849 13.4876 2.26869 13.1151 2.05352C12.8724 1.91347 12.5564 1.82237 12.0253 1.77423C11.4847 1.72528 10.7888 1.7254 9.80164 1.7254H7.71472C6.7562 1.72558 5.92665 2.27697 5.52332 3.07891H4.07019C4.54221 1.51132 5.9932 0.368186 7.71472 0.367975H9.80164Z" fill="currentColor"/></svg>'
  // 回复底部「用量」标签图标（2026-10-04 还原 dsh 回复操作条）：数据库圆柱（顶部椭圆 + 侧壁/中缝弧）。
  const ICON_USAGE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><ellipse cx="8" cy="3.6" rx="5.1" ry="1.9"/><path d="M2.9 3.6v8.8c0 1.05 2.28 1.9 5.1 1.9s5.1-.85 5.1-1.9V3.6"/><path d="M2.9 8c0 1.05 2.28 1.9 5.1 1.9s5.1-.85 5.1-1.9"/></svg>'
  // token 用量格式化（dsh「用量 69.4K tok」同款）：≥1e6 → M、≥1e3 → K 一位小数，否则原值。
  function fmtUsage(n) {
    const v = Number(n)
    if (!(v > 0)) return ''
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M'
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K'
    return String(v)
  }
  // 回复时刻（本地中文单位格式 `YYYY 年 M 月 D 日 HH : MM`；数字前导零一律省略，如 4 月 3 日 9 : 5。
  // 2026-10-04 用户定「写成 YYYY 年 MM 月 DD 日 HH : SS，数字为 02 时仅显示 2」= 时分精度 + 去前导零）。
  function fmtClock(ts) {
    const n = Number(ts)
    if (!(n > 0)) return ''
    const d = new Date(n)
    if (Number.isNaN(d.getTime())) return ''
    return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 ${d.getHours()} : ${d.getMinutes()}`
  }
  // 精确 token 计数（弹出面板用，dsh 同款千分位：69,353）。
  function fmtTok(n) {
    const v = Number(n)
    return Number.isFinite(v) && v > 0 ? v.toLocaleString('en-US') : '0'
  }
  // 「用量」按钮 + 点击弹出的明细面板（2026-10-04 还原 dsh 回复底部：按钮点开显示本轮 token 明细）。
  // 数据源 = DisplayMessage.turnUsage（后端按回合收口的合计）+ DisplayMessage.model；提供方由 modelProviderOf(模型名) 派生。
  // 面板置于 .msg-actions 内 → messageCopyText 剔除 `.msg-actions` 时一并排除，不污染复制文本。
  function usageButtonHtml(usage, model) {
    const d = usage || {}
    const input = Number(d.input) || 0
    const cacheRead = Number(d.cacheRead) || 0
    const cacheWrite = Number(d.cacheWrite) || 0
    const output = Number(d.output) || 0
    const total = input + cacheRead + cacheWrite + output
    const denom = input + cacheRead + cacheWrite
    const hit = denom > 0 ? (cacheRead / denom) * 100 : 0
    const who = model ? `${modelProviderOf({ k: 'model', v: model })}/${model}` : ''
    const rows = [
      ['提供方 / 模型', who || '—'],
      ['缓存命中', hit.toFixed(1) + '%'],
      ['未缓存输入', fmtTok(input) + ' tok'],
      ['缓存读取', fmtTok(cacheRead) + ' tok'],
      ['缓存写入', fmtTok(cacheWrite) + ' tok'],
      ['输出', fmtTok(output) + ' tok'],
    ]
      .map(([k, v]) => `<div class="up-row"><span class="up-k">${k}</span><span class="up-v">${esc(v)}</span></div>`)
      .join('')
    // 按钮与面板包进 .usage-wrap（position:relative）→ 面板左缘对齐「用量」按钮左缘（dsh 同款锚点，
    // 2026-10-04；此前挂在 .msg-actions 上 left:0 是复制钮左缘＝偏左）。
    return (
      `<span class="usage-wrap">` +
      `<button class="msg-usage" type="button" aria-expanded="false" title="本轮用量明细">${ICON_USAGE}<span class="mu-txt">用量 ${fmtUsage(total)} tok</span></button>` +
      `<div class="usage-pop" hidden><div class="up-head"><span class="up-title">${ICON_USAGE}本轮用量</span><span class="up-total">${fmtTok(total)} tok</span></div><div class="up-rows">${rows}</div></div>` +
      `</span>`
    )
  }
  // 剪贴板写入（DSH ui-primitives clipboard.ts 移植）：异步 Clipboard API 优先，
  // 非安全上下文（http 局域网 / 无 clipboard）回退 textarea + execCommand('copy')
  async function writeClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); return true } catch { return false }
    }
    const exec = typeof document.execCommand === 'function' ? document.execCommand.bind(document) : undefined
    if (!exec) return false
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.left = '-9999px'
    document.body.appendChild(el)
    el.select()
    try { return exec('copy') } catch { return false } finally { el.remove() }
  }

  // ---------- 会话 token 用量胶囊（2026-11-28 dsh UsagePill/StatsPills 形态；2026-12-09 自 inputbar/ctx-meter.js 迁入）----------
  // 数据 = CLI usage-state 快照的 usage 字段：会话累计 billedInput（未缓存输入+缓存读取+缓存写入）
  // + 输出；缓存命中率 = 缓存读取 / billedInput（dsh StatsPills 契约，单源在 CLI）。
  // 无 token 活动（total<=0）→ hidden（与 dsh 隐藏口径一致）。
  const um = { data: null, open: false }

  function usageHitText(hit) {
    if (hit == null || !Number.isFinite(Number(hit))) return ''
    const n = Math.round(Number(hit) * 10) / 10
    return ' · 缓存命中 ' + (Number.isInteger(n) ? String(n) : n.toFixed(1)) + '%'
  }

  // 成本展示：CLI 已按 /cost 同口径算好 label（¥/$ + 位数规则），web 只排版不重算价格。
  // 无成本字段（旧快照）= 不显示，兼容旧网关/旧 CLI。
  function usageCostLabel(u) {
    const c = u && u.cost
    if (!c || typeof c.label !== 'string' || !c.label) return ''
    if (c.unpriced && !(Number(c.usd) > 0)) return '未定价'
    return c.label
  }

  // 每回合组合图：柱 = 该回合 token，线 = 该回合花费（eCharts 组合图同构，双序列各自归一）。
  // 数据 = CLI usage-state 的 turns 数组，每点 = 一条 assistant API 响应（并发工具块按响应 id 去重）。
  const CHART_W = 256
  const CHART_H = 84
  const CHART_PAD = 4
  const CHART_VIEW_MAX = 60
  function fmtTurnCost(costUsd, rate) {
    const n = costUsd * (rate || 1)
    const sym = rate ? '¥' : '$'
    if (!(n > 0)) return sym + '0'
    if (n >= 1) return sym + n.toFixed(2)
    if (n >= 0.01) return sym + n.toFixed(4)
    return sym + n.toFixed(6)
  }
  function usageChartHtml(u) {
    const turns = u.turns
    if (!Array.isArray(turns)) return ''
    const all = turns
      .map((p) => ({
        turn: Number(p.turn) || 0,
        tokens: Number(p.tokens) || 0,
        costUsd: Number(p.costUsd) || 0,
      }))
      .filter((p) => p.tokens > 0)
    if (!all.length) return ''
    const pts = all.slice(-CHART_VIEW_MAX)
    const rate = Number(u.cost && u.cost.usd) > 0 && Number(u.cost && u.cost.cny) > 0
      ? Number(u.cost.cny) / Number(u.cost.usd)
      : null
    const maxTok = Math.max(...pts.map((p) => p.tokens))
    const maxCost = Math.max(...pts.map((p) => p.costUsd))
    const n = pts.length
    const slot = (CHART_W - CHART_PAD * 2) / n
    const barW = Math.max(2, Math.min(8, slot * 0.7))
    const baseY = CHART_H - CHART_PAD
    const plotH = CHART_H - CHART_PAD * 2
    const xAt = (i) => CHART_PAD + slot * (i + 0.5)
    const costY = (v) => baseY - (maxCost > 0 ? (v / maxCost) * plotH : 0)
    const tipOf = (p) =>
      '第 ' + p.turn + ' 回合 · ' + fmtTok(p.tokens) + ' tok' +
      (p.costUsd > 0 ? ' · ' + fmtTurnCost(p.costUsd, rate) : '')
    let bars = ''
    for (let i = 0; i < n; i++) {
      const h = Math.max(1, (pts[i].tokens / maxTok) * plotH)
      bars += '<rect class="um-chart-bar" data-tip="' + tipOf(pts[i]) + '" x="' + (xAt(i) - barW / 2).toFixed(1) +
        '" y="' + (baseY - h).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="1"/>'
    }
    const line = maxCost > 0
      ? '<polyline class="um-chart-line" points="' +
        pts.map((p, i) => xAt(i).toFixed(1) + ',' + costY(p.costUsd).toFixed(1)).join(' ') + '"/>' +
        (n <= 40
          ? pts.map((p, i) =>
              '<circle class="um-chart-dot" data-tip="' + tipOf(p) + '" cx="' + xAt(i).toFixed(1) +
              '" cy="' + costY(p.costUsd).toFixed(1) + '" r="1.6"/>',
            ).join('')
          : '')
      : ''
    // 透明命中列：盖满绘图区，细柱/空白处也能悬停出提示
    let hits = ''
    for (let i = 0; i < n; i++) {
      hits += '<rect class="um-chart-hit" data-tip="' + tipOf(pts[i]) + '" x="' + (CHART_PAD + slot * i).toFixed(1) +
        '" y="' + CHART_PAD + '" width="' + slot.toFixed(1) + '" height="' + plotH + '" fill="transparent"/>'
    }
    const peakCost = maxCost > 0 ? ' · 最高 ' + fmtTurnCost(maxCost, rate) : ''
    const lineLegend = maxCost > 0 ? '<span class="um-lg"><i class="um-dot-line"></i>花费</span>' : ''
    return '<div class="um-chart-head"><span>每回合</span>' +
      '<span>第 ' + pts[0].turn + '–' + pts[n - 1].turn + ' 回合</span></div>' +
      '<div class="um-chart-legend"><span class="um-lg"><i class="um-dot-bar"></i>Token</span>' + lineLegend +
      '<span class="um-chart-peak">峰值 ' + fmtUsage(maxTok) + peakCost + '</span></div>' +
      '<svg class="um-chart" viewBox="0 0 ' + CHART_W + ' ' + CHART_H + '" role="img" aria-label="每回合 token 与花费组合图">' +
      '<line class="um-chart-base" x1="' + CHART_PAD + '" y1="' + baseY + '" x2="' + (CHART_W - CHART_PAD) + '" y2="' + baseY + '"/>' +
      bars + line + hits + '</svg>'
  }

  function usagePanelHtml(u) {
    const costLabel = usageCostLabel(u)
    const costNote = u.cost && u.cost.unpriced && Number(u.cost.usd) > 0 ? ' · 含未定价模型' : ''
    const rows = [
      ['Token 用量', fmtTok(u.total) + ' tok'],
      ['缓存命中', u.cacheHit == null ? '—' : (Math.round(Number(u.cacheHit) * 10) / 10) + '%'],
      ['未缓存输入', fmtTok(u.input) + ' tok'],
      ['缓存读取', fmtTok(u.cacheRead) + ' tok'],
      ['缓存写入', fmtTok(u.cacheWrite) + ' tok'],
      ['输出', fmtTok(u.output) + ' tok'],
    ]
      .concat(costLabel ? [['总消费', costLabel + costNote]] : [])
      .map(([k, v]) => '<div class="um-row"><span class="um-k">' + k + '</span><span class="um-v">' + esc(v) + '</span></div>')
      .join('')
    return '<div class="um-head"><span class="um-title">' + ICON_USAGE + '会话用量</span>' +
      '<span class="um-total">' + fmtTok(u.total) + ' tok</span></div>' +
      usageChartHtml(u) +
      '<div class="um-rows">' + rows + '</div>'
  }

  function renderUsageMeter(u) {
    // 老 CLI 的 SSE usage-state 不带 turns：保留上一次（会话首屏由网关补全）的回合点
    if (u && typeof u === 'object' && !Array.isArray(u.turns) && um.data && Array.isArray(um.data.turns)) {
      u = { ...u, turns: um.data.turns }
    }
    um.data = u && typeof u === 'object' ? u : null
    const total = um.data ? Number(um.data.total) || 0 : 0
    if (!um.data || total <= 0) {
      usageMeterEl.hidden = true
      um.open = false
      usagePanelEl.hidden = true
      usageBtnEl.setAttribute('aria-expanded', 'false')
      return
    }
    const text = fmtUsage(total) + ' tok' + usageHitText(um.data.cacheHit)
    const costLabel = usageCostLabel(um.data)
    usageBtnEl.innerHTML = '<span class="um-ico">' + ICON_USAGE + '</span>' +
      '<span class="um-txt">' + text + '</span>' +
      (costLabel ? '<span class="um-cost">' + esc(costLabel) + '</span>' : '')
    usageBtnEl.title = '会话 token 用量：' + text + (costLabel ? ' · 总消费 ' + costLabel : '')
    usageBtnEl.setAttribute('aria-label', usageBtnEl.title)
    usagePanelEl.innerHTML = usagePanelHtml(um.data)
    bindChartTip()
    usageMeterEl.hidden = false
    if (um.open) usagePanelEl.hidden = false
  }

  // 图表悬停提示：挂 body 避开 #input-wrap 的 transform（transform 会让 position:fixed
  // 以它为包含块，坐标整体偏移；面板自身的 overflow 也会裁切内部浮层）。
  let chartTip = null
  function chartTipEl() {
    if (!chartTip) {
      chartTip = document.createElement('div')
      chartTip.className = 'um-tip'
      chartTip.hidden = true
      document.body.appendChild(chartTip)
    }
    return chartTip
  }
  function bindChartTip() {
    const chart = usagePanelEl.querySelector('.um-chart')
    if (!chart) return
    const tip = chartTipEl()
    chart.addEventListener('pointermove', (e) => {
      const text = e.target && e.target.getAttribute && e.target.getAttribute('data-tip')
      if (!text) {
        tip.hidden = true
        return
      }
      tip.textContent = text
      tip.hidden = false
      const half = tip.offsetWidth / 2
      tip.style.left = Math.max(8 + half, Math.min(window.innerWidth - 8 - half, e.clientX)) + 'px'
      tip.style.top = Math.max(tip.offsetHeight + 8, e.clientY - 12) + 'px'
    })
    chart.addEventListener('pointerleave', () => { tip.hidden = true })
  }

  function setUsageOpen(open) {
    um.open = open
    usagePanelEl.hidden = !open
    usageBtnEl.setAttribute('aria-expanded', open ? 'true' : 'false')
  }
  function closeUsageMeter() { if (um.open) setUsageOpen(false) }

export {
  closeUsageMeter,
  renderUsageMeter,
  setUsageOpen,
  um,
  usagePanelHtml,
}

