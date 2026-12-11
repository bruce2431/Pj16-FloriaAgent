// 审批卡 / 计划卡 / 提问卡渲染（2026-12-09 自 inputbar/approval.js 拆出，纯搬迁）

import { TOOL_NAMES } from './messages.js'
import { ICON_COPY, writeClipboard } from './messages/usage.js'
import { I } from '../core/icons.js'
import { mdHtml } from '../core/markdown.js'
import { esc, toast } from '../core/util.js'
import { showTakeover, takeoverEl } from './takeover.js'
import { sendApprove } from './task-dock.js'
import { shownApprovalId } from './approval-state.js'
/* @module chat/approval-card.js */
  // 2026-08-26 任务 A2：把 CLI 的 PermissionUpdate 建议转成前端可读标签/副标题
  // （addRules=始终允许/拒绝 <工具>(<内容>)；addDirectories=添加目录；setMode=权限模式）。
  // 勾选项原样透传（sendApprove.permissions → 网关 approval-response.updatedPermissions → CLI persistPermissions）。
  function sugLabel(u) {
    if (!u || typeof u !== 'object') return '记住此规则'
    switch (u.type) {
      case 'setMode': return '权限模式：' + (u.mode || '')
      case 'addDirectories': return '添加目录：' + (Array.isArray(u.directories) ? u.directories.join('、') : '')
      case 'removeDirectories': return '移除目录：' + (Array.isArray(u.directories) ? u.directories.join('、') : '')
      case 'addRules': case 'replaceRules': case 'removeRules': {
        const r = (Array.isArray(u.rules) && u.rules[0]) || null
        const tool = r && r.toolName ? r.toolName : ''
        const content = r && r.ruleContent ? r.ruleContent : ''
        const verb = u.type === 'removeRules' ? '取消规则' : (u.behavior === 'allow' ? '始终允许' : u.behavior === 'deny' ? '始终拒绝' : '始终询问')
        return (verb + (tool ? ' ' + tool : '') + (content ? ' (' + content + ')' : '')).trim()
      }
      default: return '记住此规则'
    }
  }
  function sugSub(u) {
    if (!u || typeof u !== 'object' || u.destination === 'session') return ''
    const D = { userSettings: '全局', projectSettings: '项目', localSettings: '本目录' }
    return (D[u.destination] || '') + '生效'
  }

  // ===== 审批卡正文渲染（2026-09-10 用户实测「可不可以把 json 转化为好看点的文本格式」）=====
  // 旧版把 a.input 原样 `JSON.stringify(input, null, 2)` 倒进 .appr-command —— Edit 的 old/new_string
  // 就是几十行转义 JSON（\n 满天飞、不可读）。改为按工具语义渲染：Edit=红/绿两段文本 diff，其余=
  // 中文字段标签 + 值列表（长值/多行值落成 mono 块）。纯 web 展示层格式化：进料仍是 CLI sendRequest
  // 原样透传的 a.input，不改协议、不新增后端字段。
  const FIELD_LABELS = {
    file_path: '文件', notebook_path: '文件', path: '目录', pattern: '匹配', glob: '文件过滤',
    output_mode: '输出', url: '网址', query: '关键词', prompt: '要求', offset: '起始行', limit: '行数',
    timeout: '超时', description: '说明', subagent_type: '子代理', command: '命令', content: '内容',
    old_string: '旧文本', new_string: '新文本', replace_all: '替换全部', cell_id: '单元格',
    edit_mode: '模式', new_source: '源码', run_in_background: '后台运行', model: '模型', isolation: '隔离',
  }
  const TOOL_FIELD_ORDER = {
    Read: ['file_path', 'offset', 'limit'],
    Grep: ['pattern', 'path', 'glob', 'output_mode'],
    Write: ['file_path', 'content'],
    NotebookEdit: ['notebook_path', 'cell_id', 'edit_mode', 'new_source'],
    WebFetch: ['url', 'prompt'],
    WebSearch: ['query'],
    Task: ['description', 'subagent_type', 'prompt'],
    Bash: ['command', 'description', 'timeout', 'run_in_background'],
  }
  function kvRow(label, value) {
    return `<div class="appr-kv"><span class="ak-l">${esc(label)}</span><span class="ak-v">${esc(value)}</span></div>`
  }
  function preBlock(text) { return `<pre class="appr-pre">${esc(text)}</pre>` }
  function diffBlock(label, oldStr, newStr, note) {
    const sign = (sg, s) => esc((s === '' ? '(空)' : s).split('\n').map((l) => sg + ' ' + l).join('\n'))
    const n = (s) => (s === '' ? 0 : s.split('\n').length)
    const file = label ? `<div class="appr-file">${esc(label)}</div>` : ''
    const meta = note ? `<div class="appr-meta">${esc(note)}</div>` : ''
    return file + meta +
      '<div class="appr-diff">' +
      `<div class="appr-diff-h">旧文本 · ${n(oldStr)} 行</div><pre class="appr-diff-b old">${sign('-', oldStr)}</pre>` +
      `<div class="appr-diff-h">新文本 · ${n(newStr)} 行</div><pre class="appr-diff-b new">${sign('+', newStr)}</pre>` +
      '</div>'
  }
  // 命令/正文类字段恒落 mono 代码块（哪怕一行——观感上是「一段代码」而不是「一个参数值」）；
  // 其余短值走行内「标签 + 值」，多行/超长值自动升级成块。
  const BLOCK_FIELDS = new Set(['command', 'content', 'new_source', 'prompt'])
  function fieldRow(key, value, desc) {
    const label = FIELD_LABELS[key] || key
    if (typeof value === 'boolean') return value ? kvRow(label, '是') : ''
    const s = typeof value === 'object' ? JSON.stringify(value) : String(value)
    if (desc && s.trim() === desc) return '' // 与卡头说明重复的行不再渲染一遍
    if (BLOCK_FIELDS.has(key) || s.includes('\n') || s.length > 140) {
      return `<div class="appr-kv"><span class="ak-l">${esc(label)}</span></div>${preBlock(s)}`
    }
    return kvRow(label, s)
  }
  function prettyToolInput(toolName, input, desc) {
    const o = input && typeof input === 'object' ? input : {}
    const str = (v) => (v == null ? '' : String(v))
    const present = (k) => o[k] != null && o[k] !== '' && !(Array.isArray(o[k]) && !o[k].length)
    if (toolName === 'Edit') return diffBlock(str(o.file_path), str(o.old_string), str(o.new_string), o.replace_all ? '替换文件中全部匹配' : '')
    if (Array.isArray(o.edits) && o.edits.length) { // MultiEdit 形态：逐处并列
      const head = str(o.file_path) ? `<div class="appr-file">${esc(str(o.file_path))}</div>` : ''
      return head + o.edits.map((e, i) => diffBlock(`第 ${i + 1} 处修改`, str(e.old_string), str(e.new_string), '')).join('')
    }
    // ExitPlanMode：输入里的 plan 是模型写的 Markdown 计划正文，走 mdHtml 渲染（.appr-md 作用域样式），
    // 与 CLI 弹窗 <Markdown> 同源语义；其余字段（allowedPrompts 等）仍按通用字段列表渲染。
    if (toolName === 'ExitPlanMode') {
      const plan = str(o.plan)
      const rest = Object.keys(o).filter((k) => k !== 'plan' && present(k))
      const restHtml = rest.length ? `<div class="appr-kvs">${rest.map((k) => fieldRow(k, o[k], desc)).join('')}</div>` : ''
      return (plan.trim() ? `<div class="appr-md md-scope">${mdHtml(plan)}</div>` : '') + restHtml
    }
    const order = TOOL_FIELD_ORDER[toolName] || []
    const keys = order.filter(present).concat(Object.keys(o).filter((k) => !order.includes(k) && present(k)))
    if (!keys.length) return ''
    return `<div class="appr-kvs">${keys.map((k) => fieldRow(k, o[k], desc)).join('')}</div>`
  }

  function renderApproval(a) {
    shownApprovalId = a && a.requestId ? String(a.requestId) : null
    // 2026-08-24 提问答复（web 与 CLI 均可）：AskUserQuestion 审批卡渲染为交互表单，逐题选答案，
    // 提交后经 approve 带 {input, answers} 回 CLI（网关 updatedInput 透传 → 工具拿到 answers）。
    const qs = a.input && Array.isArray(a.input.questions) ? a.input.questions : null
    if (a.toolName === 'AskUserQuestion' && qs && qs.length) {
      renderQuestionApproval(a, qs)
      return
    }
    const zh = TOOL_NAMES[a.toolName] || ''
    const headline = a.justification || a.headline || (zh || a.toolName || '工具调用')
    // 2026-08-26 任务 A2：审批增强——展示 CLI 侧 sendRequest 已上报的 description（原因说明）与
    // blockedPath（被阻止路径）；suggestions = 「记住此规则」候选（PermissionUpdate[]），可多选，
    // 允许时随 approve 带 permissions 透传回 CLI persistPermissions（复用既有 onAllow 语义，不扩协议）。
    const sugs = Array.isArray(a.suggestions) ? a.suggestions : []
    const desc = a.description && typeof a.description === 'string' ? a.description.trim() : ''
    const path = a.blockedPath && typeof a.blockedPath === 'string' ? a.blockedPath.trim() : ''
    const input = prettyToolInput(a.toolName, a.input, desc)
    // 计划审批（ExitPlanMode）：strip 行尾给一枚复制按钮，复制计划 Markdown 原文
    const planText = a.toolName === 'ExitPlanMode' && a.input && typeof a.input.plan === 'string' ? a.input.plan : ''
    // 计划审批走三选项卡（同意=自动接受编辑 / 人工同意 / 告诉应该怎么改），与 CLI buildPlanApprovalOptions 对齐
    if (a.toolName === 'ExitPlanMode') {
      renderPlanApproval(a, zh, headline, desc, path, input, planText)
      return
    }
    let sugsHtml = ''
    if (sugs.length) {
      sugsHtml = `<div class="appr-sugs">${sugs.map((s, si) => {
        const lbl = sugLabel(s)
        const sub = sugSub(s)
        return `<button type="button" class="appr-sug" data-si="${si}"><span class="as-box"></span><span class="as-copy"><span class="as-title">${esc(lbl)}</span>${sub ? `<span class="as-sub">${esc(sub)}</span>` : ''}</span></button>`
      }).join('')}</div>`
    }
    // 2026-08-22 composer takeover：审批卡占输入栏（DSH ApprovalPanel 语义），不再 appendMsg 进 chat
    showTakeover(`
      <div class="appr-card">
        <div class="appr-strip"><span class="appr-dot"></span>需要批准${zh ? ' · ' + esc(zh) : ''}${a.toolName ? '（' + esc(a.toolName) + '）' : ''}${planText ? '<button type="button" class="appr-plan-copy" title="复制计划" aria-label="复制计划">' + ICON_COPY + '</button>' : ''}</div>
        <div class="appr-body">
          <div class="appr-headline">${esc(headline)}</div>
          ${desc ? `<div class="appr-desc">${esc(desc)}</div>` : ''}
          ${path ? `<div class="appr-path"><span class="ap-l">路径</span><span>${esc(path)}</span></div>` : ''}
          <div class="appr-input">${input}</div>
          ${sugsHtml}
        </div>
        <div class="appr-btns">
          <button class="appr-deny">拒绝</button>
          <button class="appr-allow">允许</button>
        </div>
        <div class="appr-state"></div>
      </div>`, 'approval')
    const t = takeoverEl()
    const sel = new Set()
    if (sugs.length) {
      t.querySelectorAll('.appr-sug').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.si)
          if (sel.has(i)) { sel.delete(i); btn.classList.remove('sel') }
          else { sel.add(i); btn.classList.add('sel') }
        })
      })
    }
    t.querySelector('.appr-allow').addEventListener('click', () => sendApprove(a.requestId, true, null, [...sel].map((i) => sugs[i])))
    t.querySelector('.appr-deny').addEventListener('click', () => sendApprove(a.requestId, false))
    bindPlanCopy(t, planText)
  }

  // 计划复制：反馈形态同 .msg-copy（图标换对勾 1s）；卡片被重建时随 innerHTML 一并替换，无需解绑
  function bindPlanCopy(t, planText) {
    const copyBtn = t.querySelector('.appr-plan-copy')
    if (!copyBtn) return
    copyBtn.addEventListener('click', () => {
      writeClipboard(planText).then((ok) => {
        if (!ok) { toast('复制失败'); return }
        copyBtn.classList.add('copied')
        copyBtn.innerHTML = I.dshCheck
        copyBtn.title = '已复制'
        setTimeout(() => {
          if (!copyBtn.isConnected) return
          copyBtn.classList.remove('copied')
          copyBtn.innerHTML = ICON_COPY
          copyBtn.title = '复制计划'
        }, 1000)
      })
    })
  }

  // ===== 计划审批卡（ExitPlanMode）三选项 =====
  // 与 CLI buildPlanApprovalOptions 对齐：①同意（自动接受编辑）→ allow + updatedPermissions.setMode=acceptEdits
  // （CLI persistPermissions 应用，后续编辑不再逐次询问）；②人工同意 → 普通 allow，沿用原权限模式；
  // ③告诉应该怎么改 → deny + message（CLI cancelAndAbort 把修改意见回给模型，仍留在 plan 模式）。
  // 反馈文本在提交时捕获进 approvalPending.message，断连/送达失败的重试沿用同一份，不重读输入框。
  const PLAN_ACCEPT_EDITS_PERMS = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
  function renderPlanApproval(a, zh, headline, desc, path, input, planText) {
    showTakeover(`
      <div class="appr-card plan-card">
        <div class="appr-strip"><span class="appr-dot"></span>需要批准${zh ? ' · ' + esc(zh) : ''}${a.toolName ? '（' + esc(a.toolName) + '）' : ''}${planText ? '<button type="button" class="appr-plan-copy" title="复制计划" aria-label="复制计划">' + ICON_COPY + '</button>' : ''}</div>
        <div class="appr-body">
          <div class="appr-headline">${esc(headline)}</div>
          ${desc ? `<div class="appr-desc">${esc(desc)}</div>` : ''}
          ${path ? `<div class="appr-path"><span class="ap-l">路径</span><span>${esc(path)}</span></div>` : ''}
          <div class="appr-input plan-plan">${input}</div>
        </div>
        <div class="plan-choose">
          <div class="plan-choose-l">如何处理这份计划</div>
          <div class="plan-opts">
            <button type="button" class="plan-opt primary"><span class="po-num">1</span><span class="po-copy"><span class="po-title">同意，自动接受编辑</span><span class="po-sub">退出计划模式，后续文件编辑不再逐次询问</span></span></button>
            <button type="button" class="plan-opt"><span class="po-num">2</span><span class="po-copy"><span class="po-title">同意，逐次人工确认</span><span class="po-sub">退出计划模式，每次文件编辑仍会弹出审批</span></span></button>
          </div>
          <div class="plan-fb-row">
            <span class="po-num fb-num">3</span>
            <input type="text" class="plan-fb" placeholder="告诉应该怎么改，回车提交…">
            <button type="button" class="appr-deny plan-fb-send" disabled>提交意见</button>
          </div>
        </div>
        <div class="appr-state"></div>
      </div>`, 'approval')
    const t = takeoverEl()
    t.querySelector('.plan-opt.primary').addEventListener('click', () => sendApprove(a.requestId, true, null, PLAN_ACCEPT_EDITS_PERMS))
    t.querySelector('.plan-opts .plan-opt:not(.primary)').addEventListener('click', () => sendApprove(a.requestId, true))
    const fb = t.querySelector('.plan-fb')
    const send = t.querySelector('.plan-fb-send')
    // 空白（trim）不可提交；提交期间输入与按钮一并禁用（sendApprove/showApprovalError 负责）
    const syncSend = () => { send.disabled = !fb.value.trim() }
    fb.addEventListener('input', syncSend)
    fb.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && fb.value.trim()) send.click()
    })
    send.addEventListener('click', () => {
      const text = fb.value.trim()
      if (!text) return
      sendApprove(a.requestId, false, null, null, text)
    })
    bindPlanCopy(t, planText)
  }

  // 2026-08-24 提问交互表单：DSH「输入栏转化、依次显示」的降级——floria 在一张卡里列出所有问题，
  // 每题为单选（点选 option），全答完点「提交答案」→ 经审批中继回 CLI（CLI 端 handleInteractivePermission
  // 的桥应答对 allow 用 updatedInput={questions, answers}，工具即拿到答案）。
  // 2026-08-26 用户「一次仅渲染一个」：与 DSH QuestionComposer 一致的逐题语义——输入栏只显示当前一题，
  // 点选选项即记录，点「下一题」推进（带进度 第N/共M题），最后一题按钮变「提交答案」带全部 answers 回 CLI。
  function renderQuestionApproval(a, qs) {
    // 2026-08-30 提问卡对齐 DSH QuestionComposer（用户按 DSH 截图定稿）：eyebrow(header)+右上 折叠/×；
    // 编号方块选项（label+描述同行）；「输入你的答案」自由输入行（自定义答案优先于选项）；
    // 底部 <N/M> 翻题导航（可回看修改）+ 跳过本题 + 下一题/提交；整卡可折叠为一行（header+标题）。
    // 多选题（multiSelect:true）同编号方块、可多选 toggle、eyebrow 带「（可多选）」；提交时多选
    // join(", ") —— 与 CLI answers 契约对齐（record(question,string)，CLI join(", ") 同构）。
    // 取消回答 = 右上 ×（sendApprove deny），不再设「拒绝」按钮；跳过本题 = 该题留空推进（允许空答）。
    const answers = {}     // question -> string（单选）/ string[]（多选）
    const customText = {}  // question -> 自由输入文本
    const pick = {}        // question -> 'opt' | 'text'：单选本题的答案来源（点击即切换，见 pickText/pickOpt）
    const multiOf = {}     // question -> bool：多选题 = 勾选项 + 自定义文本并存（不受 pick 约束）
    let qi = 0
    let collapsed = false
    let submitting = false
    // 2026-09-30 修：单选沿用 pick 单源（点选项/点输入行二者只其一高亮、只其一参与提交）；
    // 多选下 pick 不再互斥——勾选项与自定义文本同时保留、一起提交（join(", ")，与 CLI concat 语义同构）。
    const ansOf = (q) => {
      if (multiOf[q]) {
        const arr = Array.isArray(answers[q]) ? answers[q].slice() : []
        const t = String(customText[q] || '').trim()
        if (t) arr.push(t)
        return arr.length ? arr.join(', ') : undefined
      }
      if (pick[q] === 'text') {
        const t = String(customText[q] || '').trim()
        return t || undefined
      }
      const v = answers[q]
      const s = Array.isArray(v) ? v.join(', ') : v
      return s || undefined
    }
    const submit = () => {
      submitting = true
      const out = {}
      qs.forEach((qq) => {
        const q = String(qq.question || '').trim()
        const v = ansOf(q)
        if (v) out[q] = v
      })
      sendApprove(a.requestId, true, { input: a.input, answers: out })
    }
    const bindChrome = (t) => {
      // 折叠/展开与 ×（取消回答）——展开/收起两态共用；点击 qa-top 空白处也可切换
      t.querySelector('.qa-top').addEventListener('click', (e) => {
        if (submitting || e.target.closest('.qa-x')) return
        collapsed = !collapsed
        render()
      })
      t.querySelector('.qa-x').addEventListener('click', () => {
        if (!submitting) sendApprove(a.requestId, false)
      })
    }
    function renderCollapsed() {
      const qq = qs[qi]
      const question = String(qq.question || '').trim()
      const header = String(qq.header || '提问')
      showTakeover(`<div class="appr-card qa-card qa-collapsed"><div class="qa-top"><span class="qa-fold" role="button" title="展开">${I.dshChevDown}</span><span class="qa-head"><span class="qa-eyebrow">${esc(header)}</span><span class="qa-title-sm">${esc(question)}</span></span><span class="qa-x" role="button" title="取消回答">${I.dshClose}</span></div></div>`, 'approval')
      bindChrome(takeoverEl())
    }
    function renderOne() {
      const qq = qs[qi]
      const question = String(qq.question || '').trim()
      const header = String(qq.header || '提问')
      const opts = Array.isArray(qq.options) ? qq.options : []
      const multi = qq.multiSelect === true
      const isLast = qi + 1 >= qs.length
      const fmt = (o) => (o && typeof o === 'object') ? String(o.label || '') : String(o || '')
      const descOf = (o) => (o && typeof o === 'object' && o.description) ? String(o.description) : ''
      const curAns = multi ? (Array.isArray(answers[question]) ? answers[question] : []) : answers[question]
      const isText = pick[question] === 'text'
      multiOf[question] = multi
      const hasText = String(customText[question] || '').trim().length > 0
      let rows = ''
      opts.forEach((o, oi) => {
        const label = fmt(o)
        const desc = descOf(o)
        const sel = multi ? curAns.includes(label) : (isText ? false : curAns === label)
        rows += `<button type="button" class="qa-opt${sel ? ' sel' : ''}" data-v="${esc(label)}"><span class="qa-num">${oi + 1}</span><span class="qa-copy"><span class="qa-label">${esc(label)}</span>${desc ? `<span class="qa-desc">${esc(desc)}</span>` : ''}</span></button>`
      })
      let html = '<div class="appr-card qa-card">'
      html += `<div class="qa-top"><span class="qa-fold" role="button" title="收起">${I.dshChevDown}</span><span class="qa-head"><span class="qa-eyebrow">${esc(header)}${multi ? '<span class="qa-multi-hint">（可多选）</span>' : ''}</span></span><span class="qa-x" role="button" title="取消回答">${I.dshClose}</span></div>`
      html += `<div class="qa-main"><div class="qa-title">${esc(question)}</div>`
      html += `<div class="qa-opts">${rows}</div>`
      html += `<div class="qa-inputrow${(multi ? hasText : isText) ? ' sel' : ''}"><span class="qa-input-ico">${I.dshEdit}</span><input type="text" class="qa-input" placeholder="${multi ? '输入你的答案（与勾选项一并提交）' : '输入你的答案'}" value="${esc(String(customText[question] || ''))}"></div>`
      html += `<div class="qa-foot"><div class="qa-nav"><button type="button" class="qa-nav-btn prev${qi > 0 ? '' : ' off'}" data-nav="prev" title="上一题">${I.dshChevRight}</button><span class="qa-nav-pos">${qi + 1}/${qs.length}</span><button type="button" class="qa-nav-btn next${qi < qs.length - 1 ? '' : ' off'}" data-nav="next" title="下一题">${I.dshChevRight}</button></div>`
      html += `<div class="qa-foot-btns"><button type="button" class="qa-skip">跳过本题</button><button type="button" class="appr-allow">${isLast ? '提交答案' : '下一题'}</button></div></div>`
      html += '<div class="appr-state"></div></div></div>'
      showTakeover(html, 'approval')
      const t = takeoverEl()
      bindChrome(t)
      // 2026-09-26 用户定案（单选）：①选中态由「点击」决定，不等输入；②切换来源不清空另一侧内容
      // （选过的选项、打过的字都留着）；③单选任何时刻只有一处高亮——pick[question] 是唯一判据，
      // `.qa-opt.sel` 与 `.qa-inputrow.sel` 二者只其一（聚焦态不再单独强调，见 gateway.js 的 qa-inputrow）。
      // 2026-09-30 修：以上 ③ 只适用于单选；多选下 pick 不参与——勾选高亮与自定义输入高亮可同时存在，
      // 输入行 `.sel` 由「有无自定义文本」驱动，选项高亮恒由勾选集合驱动（互不熄灭）。
      const inp = t.querySelector('.qa-input')
      const row = t.querySelector('.qa-inputrow')
      const paintOpts = () => { // 选项高亮 = 该 option 在选中集合里（单选且来源为 text 时才熄灭）
        const srcText = !multi && pick[question] === 'text'
        t.querySelectorAll('.qa-opt').forEach((b) => {
          const on = !srcText && (multi ? curAns.includes(b.dataset.v) : answers[question] === b.dataset.v)
          b.classList.toggle('sel', on)
        })
      }
      const pickText = () => { pick[question] = 'text'; if (multi) return; row.classList.add('sel'); paintOpts() }
      const pickOpt = () => { pick[question] = 'opt'; if (multi) return; row.classList.remove('sel') }
      row.addEventListener('click', () => { pickText(); inp.focus() }) // 点行任意处 = 选中本行并进入输入
      inp.addEventListener('focus', pickText) // 键盘 Tab / 程序聚焦同语义
      // 选项点选：只 toggle 行高亮不整卡重渲染（输入框不闪不失焦）；多选互不影响、单选互斥
      t.querySelectorAll('.qa-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          pickOpt()
          if (multi) {
            const v = btn.dataset.v
            const at = curAns.indexOf(v)
            if (at >= 0) curAns.splice(at, 1)
            else curAns.push(v)
            answers[question] = curAns
          } else {
            answers[question] = btn.dataset.v
          }
          paintOpts()
        })
      })
      inp.addEventListener('input', () => { // 只维护文本值（切换来源不丢字），选中态由点击决定
        const has = !!inp.value.trim()
        if (has) customText[question] = inp.value
        else delete customText[question]
        if (multi) row.classList.toggle('sel', has) // 多选：输入行高亮 = 有无自定义文本
      })
      t.querySelectorAll('.qa-nav-btn').forEach((b) => {
        b.addEventListener('click', () => {
          if (b.classList.contains('off')) return
          if (b.dataset.nav === 'prev' && qi > 0) { qi--; render() }
          if (b.dataset.nav === 'next' && qi < qs.length - 1) { qi++; render() }
        })
      })
      t.querySelector('.qa-skip').addEventListener('click', () => {
        if (submitting) return
        delete answers[question]
        delete customText[question]
        delete pick[question]
        if (isLast) submit()
        else { qi++; render() }
      })
      t.querySelector('.appr-allow').addEventListener('click', () => {
        if (submitting) return
        if (isLast) submit()
        else { qi++; render() }
      })
    }
    function render() { if (collapsed) renderCollapsed(); else renderOne() }
    render()
  }

export {
  renderApproval,
  renderQuestionApproval,
  sugLabel,
  sugSub,
}
