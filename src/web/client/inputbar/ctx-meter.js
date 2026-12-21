// 上下文占用指示（ContextMeter）+ 全局交互杂项（2026-09-10 web-src 模块化切割自 app.js v287；唯一手改处，web/app.js 为生成物）

import { route, lastNavHash, navigate } from '../chat/route.js'
import { stage, progScrollUntil, stageRelease, stageFollow, stageSync } from '../chat/stage.js'
import { gateSubmit } from '../engine/auth.js'
import { gateAwait, gws } from '../engine/gateway.js'
import { I } from '../core/icons.js'
import { sendBtn, ctxMeterEl, ctxBtnEl, ctxPanelEl, usageMeterEl, usageBtnEl, bubblePop, state } from '../engine/state.js'
import { um, setUsageOpen, closeUsageMeter } from '../chat/messages/usage.js'
import { toast, isMobile, esc } from '../core/util.js'
import { renderSettle } from '../chat/transient.js'
import { btnMode } from '../chat/approval-state.js'
import { cmd, msel, cmdPop, modelPop, modelSeatEl, toggleCmdPop, closeCmdPop, closeRiskModal, cmdMove, cmdSelect, renderCmdPop } from './commands.js'
import { addImageFiles, addUploadFiles } from './images.js'
import { mention, closeMentionPop, moveMentionSel, selectMention } from './mention.js'
import { toggleModelPop, closeModelPop, modelEscape, mselMove } from './model-select.js'
import { togglePermPop, closePermPop, psel, permPop, permSeatEl } from './permission-select.js'
import { gwSend } from './send.js'
import { setPanel } from '../sidebar/recent.js'
/* @module inputbar/ctx-meter.js */
  // ---------- 上下文占用指示（2026-08-23 dsh ContextMeter 移植）----------
  // 数据来自 /gateway/session 的 context 字段 = CLI usage-state 快照（2026-11-28 下沉：CLI 取
  // 最后一条 assistant usage ÷ getContextWindowForModel 窗口，网关只转发）。无数据 → hidden。
  // 环形 = 14px/2px 圆环，点击展开 breakdown 面板（headline + ~used/window + 占比条）。
  const ctx = { data: null, open: false }
  const CTX_RADIUS = 5.5
  const CTX_CIRC = 2 * Math.PI * CTX_RADIUS

  // 紧凑 token 计数（dsh formatTokens）：517 / 12.2K / 517K / 1.2M
  function formatTokensCompact(n) {
    const scaled = (v) => (v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10))
    if (n < 1000) return String(n)
    if (n < 1000000) return scaled(n / 1000) + 'K'
    return scaled(n / 1000000) + 'M'
  }

  function renderCtxMeter(context) {
    ctx.data = context || null
    if (!context || !(context.usedTokens >= 0) || !(context.contextWindow > 0)) {
      ctxMeterEl.hidden = true
      ctx.open = false
      ctxPanelEl.hidden = true
      ctxBtnEl.setAttribute('aria-expanded', 'false')
      return
    }
    const percent = context.percent != null
      ? Math.min(100, Math.max(0, Math.round(context.percent)))
      : Math.min(100, Math.round((context.usedTokens / context.contextWindow) * 100))
    const reading = percent + '%'
    const label = '上下文已用 ' + reading
    const dash = (CTX_CIRC * percent / 100).toFixed(3)
    ctxBtnEl.innerHTML = '<svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">' +
      '<circle class="ctx-track" cx="7" cy="7" r="' + CTX_RADIUS + '"/>' +
      '<circle class="ctx-fill" cx="7" cy="7" r="' + CTX_RADIUS + '" stroke-dasharray="' + dash + ' ' + CTX_CIRC.toFixed(3) + '" transform="rotate(-90 7 7)"/>' +
      '</svg>'
    ctxBtnEl.title = label
    ctxBtnEl.setAttribute('aria-label', label)
    ctxPanelEl.innerHTML = ctxPanelHtml(context, percent, reading)
    ctxMeterEl.hidden = false
    if (ctx.open) ctxPanelEl.hidden = false
  }

  // dsh ContextMeter 面板形态：headline「上下文已用」+ 百分比（primary）+ ~used/window（figures）+
  // 分类分段条 + 图例行（分类估算带 `~`，与 provider 精确总量不强行对齐——dsh 同口径）。
  // 分类键与顺序固定；`fixed` = 系统提示 + 工具 schema（转录取不到，取用量与消息估算的差值）。
  const CTX_ROWS = [
    ['fixed', '系统提示与工具', 's-system'],
    ['user', '用户消息', 's-user'],
    ['assistant', '助手回复', 's-assistant'],
    ['thinking', '思考', 's-thinking'],
    ['toolCall', '工具调用', 's-toolcall'],
    ['toolResult', '工具结果', 's-toolresult'],
    ['attachment', '附件', 's-attach'],
  ]
  const CTX_REST = CTX_ROWS.slice(1)
  const CTX_SCHEMA_CLS = ['s-ts0', 's-ts1', 's-ts2', 's-ts3', 's-ts4']
  // 饼图/图例的组成：系统提示、各工具 schema、剩余系统、消息与工具消耗。
  function ctxParts(context) {
    const b = context.breakdown || {}
    const parts = []
    const schemas = Array.isArray(context.toolSchemas) ? context.toolSchemas : []
    if ((context.systemPrompt || 0) > 0 || schemas.length) {
      if ((context.systemPrompt || 0) > 0) {
        parts.push({ label: '系统提示', cls: 's-system', tokens: context.systemPrompt })
      }
      schemas.forEach((t, i) => {
        if ((t.tokens || 0) > 0) {
          parts.push({ label: '工具 ' + t.name, cls: CTX_SCHEMA_CLS[i % CTX_SCHEMA_CLS.length], tokens: t.tokens })
        }
      })
      if ((b.fixed || 0) > 0) parts.push({ label: '其他系统开销', cls: 's-fixed', tokens: b.fixed })
    } else {
      parts.push({ label: '系统提示与工具', cls: 's-system', tokens: b.fixed || 0 })
    }
    for (const [k, label, cls] of CTX_REST) {
      if ((b[k] || 0) > 0) parts.push({ label, cls, tokens: b[k] })
    }
    return parts.filter((p) => p.tokens > 0)
  }
  const pctOfWindow = (tokens, contextWindow) => {
    if (!(contextWindow > 0)) return '0%'
    const p = (tokens / contextWindow) * 100
    return p < 1 && p > 0 ? '<1%' : Math.round(p) + '%'
  }

  // 环形饼图（ECharts pie blocks 风格）：分类按估算占比分扇区，缺口 = 未用空间；
  // 中心显示已用百分比。颜色与图例共用 s-* 色。
  const CTX_PIE_R = 46
  function ctxPieHtml(context, percent) {
    const parts = ctxParts(context)
    const total = parts.reduce((sum, p) => sum + p.tokens, 0)
    const usedFrac = Math.max(0, Math.min(1, context.usedTokens / context.contextWindow))
    const circ = 2 * Math.PI * CTX_PIE_R
    let offset = 0
    let segs = ''
    if (parts.length && total > 0 && usedFrac > 0) {
      for (const p of parts) {
        const frac = (p.tokens / total) * usedFrac
        if (!(frac > 0)) continue
        const len = frac * circ
        segs += '<circle class="ctx-pie-seg ' + p.cls + '" cx="60" cy="60" r="' + CTX_PIE_R + '"' +
          ' stroke-dasharray="' + len.toFixed(2) + ' ' + Math.max(0, circ - len).toFixed(2) + '"' +
          ' stroke-dashoffset="' + (-offset).toFixed(2) + '" transform="rotate(-90 60 60)">' +
          '<title>' + esc(p.label + ' ~' + formatTokensCompact(p.tokens) + ' · ' + pctOfWindow(p.tokens, context.contextWindow)) + '</title>' +
          '</circle>'
        offset += len
      }
    }
    return '<div class="ctx-pie-wrap">' +
      '<svg class="ctx-pie" viewBox="0 0 120 120" role="img" aria-label="上下文占比饼图">' +
      '<circle class="ctx-pie-track" cx="60" cy="60" r="' + CTX_PIE_R + '"/>' +
      segs +
      '<text class="ctx-pie-pct" x="60" y="60">' + percent + '%</text>' +
      '<text class="ctx-pie-sub" x="60" y="76">已用</text>' +
      '</svg></div>'
  }

  function ctxPanelHtml(context, percent, reading) {
    const fmt = formatTokensCompact
    const figures = '~' + fmt(context.usedTokens) + ' / ' + fmt(context.contextWindow)
    const parts = ctxParts(context)

    // 自动压缩阈值（未配置阈值/超出窗口不显示）。
    const th = context.autoCompactThreshold

    const legend = parts.length
      ? '<div class="ctx-rows">' + parts.map((p) =>
          '<div class="ctx-row"><span class="ctx-sw ' + p.cls + '"></span>' +
          '<span class="ctx-name">' + esc(p.label) + '</span>' +
          '<span class="ctx-val">~' + fmt(p.tokens) +
          '<em>' + pctOfWindow(p.tokens, context.contextWindow) + '</em></span></div>',
        ).join('') + '</div>'
      : ''

    // 输入明细（provider 精确 usage）：缓存命中 / 未命中（打叉）/ 缓存写入。
    const u = context.usage
    const usageHtml = u
      ? '<div class="ctx-block"><div class="ctx-sub">输入明细</div>' +
        '<div class="ctx-kv"><span>缓存命中</span><span>' + fmt(u.cacheRead || 0) + '</span></div>' +
        '<div class="ctx-kv ctx-miss"><span>缓存未命中 ×</span><span>' + fmt(u.input || 0) + '</span></div>' +
        '<div class="ctx-kv"><span>缓存写入</span><span>' + fmt(u.cacheCreate || 0) + '</span></div>' +
        '</div>'
      : ''

    // 工具明细（转录估算）：按工具名拆分「调用 / 结果」token，前 10，各工具独立色点。
    const TOOL_COLORS = ['#1e3a8a', '#1d4ed8', '#2563eb', '#3b82f6', '#4d6bfe', '#60a5fa', '#7b93ff', '#93a8ff', '#b0c0ff', '#cdd7ff']
    const toolRows = context.toolDetail && context.toolDetail.length
      ? '<div class="ctx-block"><div class="ctx-sub">工具明细</div>' + context.toolDetail.slice(0, 10).map((it, i) =>
          '<div class="ctx-kv"><span class="ctx-ellip"><i class="ctx-tool-dot" style="background:' +
          TOOL_COLORS[i % TOOL_COLORS.length] + '"></i>' + esc(it.name) + '</span>' +
          '<span>调 ~' + fmt(it.call || 0) + ' · 果 ~' + fmt(it.result || 0) + '</span></div>',
        ).join('') + '</div>'
      : ''
    const topList = (items) => items.slice(0, 5).map((it) =>
      '<div class="ctx-kv"><span class="ctx-ellip">' + esc(it.name) + '</span><span>~' + fmt(it.tokens) + '</span></div>',
    ).join('')
    const topAtts = context.topAttachments && context.topAttachments.length
      ? '<div class="ctx-block"><div class="ctx-sub">Top 附件</div>' + topList(context.topAttachments) + '</div>'
      : ''

    const foot = th > 0
      ? '<div class="ctx-foot">自动压缩阈值 ~' + fmt(th) + ' · ' +
        pctOfWindow(th, context.contextWindow) + '</div>'
      : ''

    return '<div class="ctx-header">' +
      '<span class="ctx-headline">上下文已用</span>' +
      '<span class="ctx-percent">' + reading + '</span>' +
      '<span class="ctx-figures">' + figures + '</span>' +
      '</div>' +
      ctxPieHtml(context, percent) +
      legend + foot + usageHtml + toolRows + topAtts
  }

  function setCtxOpen(open) {
    ctx.open = open
    ctxPanelEl.hidden = !open
    ctxBtnEl.setAttribute('aria-expanded', open ? 'true' : 'false')
  }
  function closeCtxMeter() { if (ctx.open) setCtxOpen(false) }

  // 「点是否落在底栏（#input-wrap = 输入栏 + 命令浮窗）」——底栏是过滤文本的唯一输入面，
  // 在底栏内点击/聚焦/拖选不得收起 @ 浮窗（2026-11-08 用户实报「@ 时点底栏工具栏就消失」）。
  // 用 composedPath：行内点击会先重渲 innerHTML，冒泡到这里时 e.target 可能已脱离 DOM。
  function inBottomBar(e) {
    const bar = $('input-wrap')
    const path = e.composedPath ? e.composedPath() : null
    return path ? path.includes(bar) : !!bar && bar.contains(e.target)
  }
  // 浮窗外部关闭（对齐 dsh 语义：mousedown 时机 + contains 判断——mousedown 在 DOM 变更前命中目标，
  // 天然免疫 innerHTML 重渲染把被点元素摘除后 e.target.closest() 返回 null 误判「点外关闭」的浮窗闪关/复开）
  document.addEventListener('mousedown', (e) => {
    // 上下文面板：点 #ctx-meter 外（环形按钮除外，其 click toggle 接管开合）= 关闭（dsh ContextMeter pointerdown）
    if (ctx.open && !ctxMeterEl.contains(e.target)) closeCtxMeter()
    // 会话用量面板：点 #usage-meter 外关闭（同 ContextMeter 语义）
    if (um.open && !usageMeterEl.contains(e.target)) closeUsageMeter()
    // 风险确认门开启时点外/Esc 由玻璃壳（UI SDK）收口，本层不越权关闭命令列表
    if (cmd.confirming) return
    // 命令菜单：点卡片外（+ 按钮除外，其 click toggle 接管开合）= 关闭（dsh PopupSelectView pointerdown capture）。
    // 底栏整体不算外（2026-10-14 待办 20 / 2026-11-08）：过滤文本就在底栏，底栏内任何点击
    // （输入区、附件胶囊、工具行空白）都不得关掉工具栏；各按钮自己的开关语义不变。
    if (cmd.open && !inBottomBar(e)) closeCmdPop()
    // 模型菜单：点 root 外（模型 trigger 除外，其 click toggle 接管开合）= 关闭（dsh ModelSelect mousedown + rootRef.contains）
    if (msel.open && !modelPop.contains(e.target) && !modelSeatEl.contains(e.target)) closeModelPop()
    // 权限模式菜单：同模型菜单判据（点 trigger 或弹层外关闭）
    if (psel.open && !permPop.contains(e.target) && !permSeatEl.contains(e.target)) closePermPop()
  })
  // 点击空白关闭弹层（@ 浮窗 / 整理会话 / 最近气泡）
  document.addEventListener('click', (e) => {
    // 输入内 chip 的 × 删除归 composer-cm widget 自有监听（CM 事务删除，DOM 直删会腐蚀 doc）；
    // 此处只管 @ 会话的外点关闭——@ 的弹窗就是工具栏 #cmd-pop（2026-10-25 定案唯一弹窗），
    // 点工具栏内部不关，点外部才收（mousedown 链已先关过一次，这里是幂等兜底）。
    // 用 composedPath 判「点是否落在浮窗内」：行内点击会先触发 cmdSelect 重渲（innerHTML 替换），
    // 冒泡到这里时 e.target 已脱离 DOM，closest('#cmd-pop') 恒为 null ⇒ 误判点外、@ 浮窗刚进视图
    // 就被关掉（2026-10-25 根因）。composedPath 在派发时固定，重渲后仍含原祖先链。
    const inCmdPop = e.composedPath ? e.composedPath().includes(cmdPop) : (e.target.closest && !!e.target.closest('#cmd-pop'))
    // 底栏内点击不关 @ 浮窗（2026-11-08 用户定案）：点在底栏外（侧栏/消息流/浮层外）才收。
    if (!inCmdPop && !inBottomBar(e)) closeMentionPop()
    if (!bubblePop.contains(e.target)) bubblePop.classList.remove('show')
  })
  // 风险确认门：Escape 关闭（dsh Modal 的 Escape onClose 监听；输入栏 keydown 不覆盖遮罩态）
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (ctx.open) closeCtxMeter()
      if (um.open) closeUsageMeter()
      if (cmd.confirming) closeRiskModal()
    }
  })

  // composer（只读；网关模式由下方 gatewayInit 的 gwSend 接管）
  sendBtn.innerHTML = I.dshSend // 2026-08-21 dsh 移植：发送 = dsh IconSendOutline16
  $('cmd-btn').innerHTML = I.dshPlus // 2026-08-21 dsh 移植：+ 按钮 = dsh IconPlusOutline16（命令菜单）
  // 2026-08-28 v137：图片上传入口在 + 浮窗「图片」tab（独立按钮移除）；选完图关浮窗，胶囊显示在输入栏上方
  $('img-file').addEventListener('change', () => {
    addImageFiles(Array.from($('img-file').files || []))
    $('img-file').value = '' // 允许重复选同一文件
    closeCmdPop()
  })
  // 文件上传（2026-09-12）：+ 浮窗「上传文件」行选完 → addUploadFiles 顺序上传落盘，路径回填输入栏
  $('file-upload').addEventListener('change', () => {
    addUploadFiles(Array.from($('file-upload').files || []))
    $('file-upload').value = '' // 允许重复选同一文件
    closeCmdPop()
  })
  // 附件胶囊行（#img-pills）2026-10-16 待办 6 还原：渲染 + × 移除监听收在 inputbar/images.js
  // （renderImgPills 自绑），本模块不挂胶囊事件。正文引用仍是唯一内容真相（editor-attachments）。
  // 底栏 input/paste/keydown 监听已随 CM6 接管（2026-10-14 #17 B 口径）迁入 composer-cm.js 的
  // updateListener / domEventHandlers——#input contenteditable 退役，本模块不再挂输入区事件。
  // 2026-09-06 拖拽上传：文件拖进页面任意处 → 全屏浮层提示，松手入列。只拦 dataTransfer 含 Files 的
  // 拖拽（页面内拖选文字/链接原样不受影响）；dragenter/leave 计数对抗子元素穿越，浮层 pointer-events:none
  // 事件全落 document。2026-10-22：按类型分流——图片走 addImageFiles（缩略图胶囊 + 视觉上行），
  // 其余文件走 addUploadFiles（上传落盘 + 文件胶囊 + 正文链接），此前 filter 只留 image/* 导致非图片拖拽无反应。
  // 落点按指针所在区域判定：落在 work 编辑区且有打开文件 → target='work' + 该文件相对路径（文档邻位槽位）；
  // 其余位置一律底栏 composer（会话缓存，无正文引用）。
  function dropTargetAt(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY)
    if (el && el.closest && el.closest('#wk-ed-body') && state.workFile) {
      return { target: 'work', filePath: state.workFile }
    }
    return { target: 'composer', filePath: '' }
  }
  const dropOverlay = $('drop-overlay')
  let dragDepth = 0
  document.addEventListener('dragenter', (e) => {
    if (gateAwait || !e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return
    e.preventDefault()
    dragDepth++
    dropOverlay.hidden = false
  }, true)
  document.addEventListener('dragover', (e) => {
    if (!dragDepth) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }, true)
  document.addEventListener('dragleave', () => {
    if (!dragDepth) return
    if (--dragDepth === 0) dropOverlay.hidden = true
  }, true)
  document.addEventListener('drop', (e) => {
    if (!dragDepth) return
    e.preventDefault()
    dragDepth = 0
    dropOverlay.hidden = true
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
    const imgs = files.filter((f) => /^image\//.test(f.type))
    const others = files.filter((f) => !/^image\//.test(f.type))
    const { target, filePath } = dropTargetAt(e)
    if (imgs.length) addImageFiles(imgs, target, filePath)
    if (others.length) addUploadFiles(others, target, filePath)
  }, true)
  // 2026-09-06 纯文本复制：鼠标选中复制走浏览器默认会连 text/html 一起写剪贴板
  // （粘回输入栏/外部富文本编辑器保留背景色等样式），全局拦截 copy 只写 text/plain。
  // 2026-10-09 扩展：消息区选区先还原**原始 md 源码**；2026-10-15 任务D 收口为
  // @floria/cm6 摊出的 copyRenderedSelection（公式块还原 `$…$`/`$$…$$` 源码，整块覆盖用 data-md
  // 原文，块内碎片/非消息区返回 null）→ 回落纯文本。此拦截是全局唯一入口（msg-actions 不再另起 copy 监听）。
  document.addEventListener('copy', (e) => {
    // 上游已处理（如 CodeMirror6 在 contentDOM 自写全文剪贴板并 preventDefault，只 preventDefault 不阻断冒泡）：
    // 此时再用 window.getSelection().toString() 覆盖，只会拿到 CM6 视口内已渲染的行 → 长选区复制被截断。
    if (e.defaultPrevented) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) return
    const text = copyRenderedSelection({ selection: sel }) || sel.toString()
    // 2026-10-16 图片随复制走：选区覆盖到的消息图片写成 text/html（<img src=绝对 URL>）。此前本拦截
    // 只写 text/plain 便 preventDefault ⇒ 复制图片时图片被整个丢掉，「复制 → 粘到底栏」得不到任何图。
    // 两路并存：有文本仍有纯文本（粘成文字），有图片多带 html 分量（粘到底栏 → 拉字节 → 图片胶囊）。
    const html = copyRenderedImages(sel)
    if (!text && !html) return
    if (text) e.clipboardData.setData('text/plain', text)
    if (html) e.clipboardData.setData('text/html', html)
    e.preventDefault()
  })
  // 模型 seat 的 chevron 是静态 DOM（dsh 移植，随 open 翻转），初始塞入 dsh IconChevronDownOutline14
  $('model-seat').querySelector('.chevron').innerHTML = I.dshChevDown
  // 权限模式 seat（与模型座同套件）：相同 chevron 与开合
  $('perm-seat').querySelector('.chevron').innerHTML = I.dshChevDown
  // 命令菜单 / 模型菜单按钮（2026-08-21 dsh 输入栏移植；controller 定义见下）
  $('cmd-btn').addEventListener('click', () => { if (gateAwait || state.mgr) return; toggleCmdPop() })
  $('model-seat').addEventListener('click', () => { if (gateAwait || state.mgr) return; toggleModelPop() })
  $('perm-seat').addEventListener('click', () => { if (gateAwait || state.mgr) return; togglePermPop() })
  ctxBtnEl.addEventListener('click', () => { if (gateAwait || state.mgr || ctxMeterEl.hidden) return; setCtxOpen(!ctx.open) })
  usageBtnEl.addEventListener('click', () => { if (gateAwait || state.mgr || usageMeterEl.hidden) return; setUsageOpen(!um.open) })
  sendBtn.addEventListener('click', () => {
    if (gateAwait) { gateSubmit(); return } // token 门态：点击发送 = 提交 token
    // 2026-09-05 定案：停止键只在回合进行中且输入栏为空时显示，点击发 interrupt（网关按
    // sessionId 精确路由 → CLI Ctrl+C 同路径）；有内容时显示发送键，点击=发送排队续发
    // （gwSend 无回合态守卫，不打断）。输入中的文字保留在输入栏不丢（打断后可继续编辑发送）。
    if (btnMode === 'stop' && state.currentHash && gws && gws.readyState === 1) {
      gws.send(JSON.stringify({ type: 'interrupt', sessionId: state.currentHash }))
      return
    }
    if (!gwSend()) toast('只读查看 · 无法发送')
  })
  // 底栏 keydown（token 门/IME/cmd/msel/mention/退格删 chip/Enter 发送）已迁 composer-cm.js
  // cmOnKeydown（CM domEventHandlers，判定次序逐分支原样保留）。

  // 路由
  // 2026-08-28 pushState 配套：popstate 兜底浏览器前进/后退（navigate 同步 route 后同值跳过）；
  // hashchange 保留为旧 hash 链接/手动改 hash 的兜底（pathname 优先级更高，仅在根路径生效）。
  window.addEventListener('popstate', () => {
    if (lastNavHash !== null && location.pathname === lastNavHash) { setLastNavHash(null); return }
    setLastNavHash(null)
    route()
  })
  window.addEventListener('hashchange', () => {
    if (lastNavHash !== null && location.hash === lastNavHash) { setLastNavHash(null); return }
    setLastNavHash(null)
    route()
  })
  // 展开态头部 floria 头像 = 折叠侧栏按钮（2026-09-02 调整：不再回首页新建会话）
  const logoBtn = document.querySelector('.floria-logo')
  if (logoBtn) logoBtn.addEventListener('click', () => setPanel(false))
  // 两层消息流（2026-09-08 定案；2026-09-09 释放链铲除）：
  // ① 屏幕尺寸变化（旋转/缩放）→ 占位高度跟随新 clientHeight（「占位大小根据屏幕大小计算」）
  window.addEventListener('resize', () => { if (stage.active) stageSync() })
  // ② 用户滚动输入（滚轮/触摸拖拽/鼠标拖滚动条/键盘）一律**只让位、永不摘占位**（2026-09-09
  //    用户定案「为什么还会有释放链这种东西」——占位=真实 DOM 实体，与回合绑定，用户输入不在
  //    其生命周期内；任何一处的 remove 都被实测定性为「死掉」）。触摸链：手势（含惯性，
  //    touchend 后 scroll 静默 500ms 判停）期 touchHold 冻结程序跟随防 WebKit 触摸滚动基准
  //    断裂，静默后 yielded 永久让位；tap（拖拽位移 ≤6px）不让位。stageRelease 仅剩视图级
  //    退出调用（切会话/回首页/管理视图/项目预览）。
  // 旧体系三类内容几何监听（折叠 toggle 重算/收起 click 接管/图片 load 重算）随动态占位退役：
  // 占位恒定 → 内容收起不再令 scrollTop 越出 maxScroll（无 clamp 闪动），图片异步撑高只改变
  // 跟随目标而跟随每次渲染出口现算（renderSettle→stageSync→stageFollow），无需事件驱动重算。

export {
  CTX_CIRC,
  CTX_RADIUS,
  closeCtxMeter,
  ctx,
  ctxPanelHtml,
  dragDepth,
  dropOverlay,
  formatTokensCompact,
  logoBtn,
  renderCtxMeter,
  setCtxOpen,
  touchY,
  touchY0,
  touchYield,
}
