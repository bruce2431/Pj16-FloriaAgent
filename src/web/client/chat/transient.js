// 瞬态区渲染 + 落定对账（2026-12-09 自 inputbar/approval.js 拆出，纯搬迁）

import { ICON_COPY, pendingUserMsgs } from './messages.js'
import { stage, stageSync } from './stage.js'
import { apiUrl, gws } from '../engine/gateway.js'
import { messagesEl, state, live } from '../engine/state.js'
import { esc, toast } from '../core/util.js'
import { mdHtml } from '../core/markdown.js'
import { renderUserText } from '../inputbar/mention.js'
import { firstSendHash } from '../sidebar/recent.js'
import { claimTimerSet, syncTurnLive, procLabel } from './turn-live.js'
/* @module chat/transient.js */
  // /btw 侧问临时卡片（2026-12-15）：不进会话转录，按会话驻留内存；并入暂态区 #live-zone 渲染。
  // 回答来自网关 POST /gateway/btw → 在线 CLI runSideQuestion（与 CLI /btw 同源）。
  const sideQs = []
  let sideSeq = 0
  async function askSideQuestion(hash, question) {
    const item = { id: ++sideSeq, hash, question, response: '', error: '', loading: true }
    sideQs.push(item)
    renderTransient()
    try {
      const res = await fetch(apiUrl('/gateway/btw'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: hash, question }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data || data.ok === false) throw new Error((data && data.error) || '侧问失败')
      item.response = typeof data.response === 'string' ? data.response : ''
      if (!item.response) throw new Error('未收到回答')
    } catch (e) {
      item.error = (e && e.message) || '侧问失败'
    }
    item.loading = false
    if (state.currentHash === hash) renderTransient()
  }
  function sideQHtml(q) {
    const body = q.loading
      ? '<div class="sq-loading">回答中…</div>'
      : q.error
        ? '<div class="sq-err">' + esc(q.error) + '</div>'
        : '<div class="sq-body md-scope">' + mdHtml(q.response || '') + '</div>'
    return '<div class="side-q msg-in" data-sq="' + q.id + '"><div class="sq-head"><span class="sq-tag">/btw</span><span class="sq-question">' + esc(q.question) + '</span><button type="button" class="sq-close" title="收起" aria-label="收起">×</button></div>' + body + '</div>'
  }
  function renderTransient() {
    const cur = state.currentHash
    const authLive = !!messagesEl.querySelector('details.done-fold.done-live[data-m]')
    // 事务期（首条消息乐观权威窗口）项 hash 暂空：hash='' 且事务在场（firstSendHash===cur，
    // 含导航前 ''==='') 的项计入本会话——首页发送瞬间 currentHash/firstSendHash 双空也要能渲
    // 出开启主张；'' 项的清理由会话切换/事务回滚/撤回链负责（renderSession 869/ws-failed/renderHome）
    const local = pendingUserMsgs.filter((p) => p.hash === cur || (p.hash === '' && firstSendHash === cur))
    const bubble = authLive ? [] : local.filter((p) => p.form === 'bubble')
    // 排队区合并（2026-08-30 清单#4②）：本地乐观项（dock 形态 + 权威在场时降级的气泡项）
    // + CLI 队列快照（live.queueRemote，queue-state SSE / queued 首载）。文本去重防 web 自发
    // 消息与 CLI 快照回报双份；按入队 ts 升序（FIFO）。首条消息事务期 remote 不渲（注入中
    // 开启消息保持对话流气泡形态，快照照渲会同条消息以「排队中」重现 = 三态第②态根源）。
    const inTx = firstSendHash && firstSendHash === cur
    const remote = cur && !inTx ? (live.queueRemote || []) : []
    const dockItems = []
    const seen = new Set()
    for (const p of local) {
      const t = String(p.text || '')
      if (!t || seen.has(t)) continue
      seen.add(t)
      if (!authLive && p.form === 'bubble') continue // 开启气泡走气泡渲染，不进 dock
      dockItems.push({ content: t, ts: p.baseTs || p.claimTs || Date.now(), imgs: Array.isArray(p.imgs) ? p.imgs : [] })
    }
    for (const q of remote) {
      if (q && typeof q.content === 'string' && q.content && !seen.has(q.content)) {
        seen.add(q.content)
        // 跨会话来件在队列里同样标来源（CLI 侧 queue-state 已把 wrapper 剥成 content+from，
        // 见 gatewayClient.queueItemsFromSnapshot）——排队区不出现原始 XML 包装文本
        dockItems.push({ content: q.content, from: q.from || null, ts: typeof q.ts === 'number' ? q.ts : 0 })
      }
    }
    dockItems.sort((a, b) => (a.ts || 0) - (b.ts || 0))
    const qs = cur ? sideQs.filter((q) => q.hash === cur) : []
    if (!bubble.length && !dockItems.length && !qs.length) {
      const z0 = document.getElementById('live-zone')
      if (z0) z0.remove()
      claimTimerSet(false)
      syncTurnLive()
      renderSettle() // zone 摘除 = 内容高度骤减：两层占位/scrollTop 立即对账（防 clamp 跳变）
      return
    }
    // 签名跳过：区内容无变化的重复调用（400ms 防抖刷新/逐条 SSE）不重建 DOM——重建会重播
    // msg-in 入场动画（跳字/滚动路径上的闪烁根源）
    const sig = JSON.stringify([authLive, bubble.map((p) => p.text), dockItems.map((q) => [(q.from && q.from.title) || '', q.content]), qs.map((q) => [q.id, q.loading, q.response, q.error])])
    let zone = document.getElementById('live-zone')
    if (zone && zone.dataset.sig === sig) {
      claimTimerSet(bubble.length > 0)
      syncTurnLive()
      return
    }
    // 重建事务先移除旧区（2026-09-07 偶发重复渲染根修：漏移除则旧 zone 残留 DOM，新 zone
    // 插到 spacer 前、getElementById 恒拿最旧第一个 → 其 sig 永不匹配 → 只增不减；回合运行中
    // 走增量路径无整页重建洗地，queue-state/吸收翻转连发即堆出「排队消息 ×N」历史快照层）。
    // 不变量：#live-zone 全文档至多一个，由本函数独占维护。
    if (zone) zone.remove()
    zone = document.createElement('div')
    zone.id = 'live-zone'
    zone.dataset.sig = sig
    // 容器恒插在 .pin-stage 之前（两层占位块必须是 #messages 末元素）；display:contents 不产生盒，
    // 子元素即 #messages 直接 flex 参与者，布局与散挂时完全一致（styles.css #live-zone）
    messagesEl.insertBefore(zone, messagesEl.querySelector('.pin-stage'))
    // 2026-08-30 排队图片：本地乐观项带图 → 渲染缩略图并剥 [Image #N] 占位（占位仅供 CLI 注入
    // 对应 pastedContents，原样显示即「排队图片没有渲染」根因）；remote（CLI 队列快照）无图数据仅文本。
    // 乐观开启气泡与落盘气泡同构（2026-09-07）：带复制按钮（document 级委托天然可点），否则落盘
    // 接管帧按钮凭空出现（无按钮→有按钮形态跳变）。
    zone.innerHTML =
      bubble.map((p) => {
        const imgs = Array.isArray(p.imgs) && p.imgs.length ? p.imgs : []
        const imgsHtml = imgs.length
          ? '<div class="msg-imgs">' + imgs.map((im) => '<img class="msg-img" src="' + (im.dataUrl || '') + '" alt="">').join('') + '</div>'
          : ''
        // 上传文件已是正文 md 链接（文件 chip），乐观气泡与落盘气泡同构，无独立卡片。
        const bodyText = String(p.text).replace(/\s*\[Image #\d+\]/g, '')
        // 正文渲染与落盘气泡同源（messages.js userBodyHtml → mdHtml）：此前乐观侧走 renderUserText
        // （esc 裸文本、无块级包裹），落盘侧出 <p>（styles.css `.msg .body p { margin: 3px 0 }` 上下各 3px）
        // ⇒ 接管帧气泡高度跳 6px、多行文本还从「空白折叠」变 <br>（2026-09-15 用户实测「气泡大小有微小差异」）。
        // 同构不变量见下（乐观开启气泡与落盘气泡同构，2026-09-07 定案）——body 渲染是它此前漏网的一环。
        const bodyInner = mdHtml(bodyText)
        // 纯图/纯文件消息：无 .body 空气泡、无复制按钮（落盘接管帧同构同去，2026-09-07 空气炮根修）
        return '<div class="msg user msg-in" data-t="u">' + (bodyInner ? '<div class="body md-scope">' + bodyInner + '</div>' : '') + imgsHtml + (bodyInner ? '<div class="msg-actions"><button class="msg-copy" title="复制" aria-label="复制">' + ICON_COPY + '</button></div>' : '') + '</div>'
      }).join('') +
      (bubble.length
        ? '<details class="done-fold done-live msg-in" id="claim-fold" open><summary>' + procLabel('正在处理', '0s') + '</summary><div class="done-body"></div></details>'
        : '') +
      (dockItems.length
        ? '<div class="queue-dock" id="queue-dock">' + dockItems.map((q) => {
            const imgs = Array.isArray(q.imgs) && q.imgs.length
              ? '<div class="q-imgs">' + q.imgs.map((im) => '<img class="q-img" src="' + (im.dataUrl || '') + '" alt="">').join('') + '</div>'
              : ''
            const txt = String(q.content).replace(/\s*\[Image #\d+\]/g, '')
            // 来源行在 q-body 首行（排队项是单行 flex；行内首行即视觉上方）
            const who = q.from && q.from.title ? '<div class="q-who">来自 会话：' + esc(String(q.from.title)) + '</div>' : ''
            // 纯图排队项（[Image #N] 剥出后无文本）不渲染空气泡段 <p>，否则图片上方凭空多一行高
            // 气泡归属文字、不归属图片（2026-09-19 用户定案「总是文字有气泡而图片没有」）：
            // 气泡壳挂在 .q-text 上（styles.css），不在 .q-item 上——纯文本项=一个气泡；纯图项无
            // .q-text ⇒ 无气泡、整张图即点击体（点图催办不开大图；大图只认 .msg-img，此处恒 .q-img）；
            // 文字+图项=文字带气泡、图片在气泡外裸渲染。归属由 DOM 结构本身决定，无额外类/状态源。
            const body = txt ? '<div class="q-text"><p>' + renderUserText(txt) + '</p></div>' : ''
            return '<div class="q-item" role="button" title="点击催办：结束当前思考，本条立即并入本轮"><div class="q-body">' + who + body + imgs + '</div></div>'
          }).join('') + '</div>'
        : '') +
      qs.map(sideQHtml).join('')
    claimTimerSet(bubble.length > 0)
    syncTurnLive() // 主张折叠在场 = 回合开启运行态（停止键）；权威接管/吸收后按实况校准
    renderSettle()
  }
  // 渲染权威出口对账（2026-09-08 两层消息流收口）：渲染链每动 DOM 后在此强制 stageSync——
  // 占位块重挂/高度校准/气泡重定位/两层跟随归位；占位未激活零开销。暂态区 #live-zone 高度
  // 随乐观气泡/主张折叠/排队区增减、queue-state SSE 直调 renderTransient、发送瞬间主张上屏
  // 等路径全部经此对账，无盲区。占位=机制态（内存状态机+DOM 投影），渲染权威是事实源。
  function renderSettle() {
    if (!stage.active) return
    stageSync()
  }
  // 2026-09-10 排队消息催办：点击排队气泡 = 「这条我等不及了」——请求引擎把当前正在飞的
  // 生成流就地收尾，好让本轮 drain 把它作为注入引导织进当前折叠体（与「模型自然答完后排队
  // 消息被纳入」同一条路径、同一种渲染）。**不是中断**：不改回合边界、不撤回、不产生新回合、
  // 不产生新的乐观气泡。
  // 动作是队列级的（非按条定位）：网关按会话把 {type:'queue-nudge'} 路由给在线 CLI，由 CLI
  // 侧判活决定是否置位（无在飞生成 / 队列里没有可 drain 的用户消息 → 静默 no-op）。
  // 事件委托：队列区 DOM 由 renderTransient 反复重建（签名跳过不等于恒不重建），逐项绑定会
  // 随重建失效（同 .msg-copy/.ch-toggle 的委托写法）。
  document.addEventListener('click', (e) => {
    const item = e.target && e.target.closest ? e.target.closest('.q-item') : null
    if (!item || !messagesEl.contains(item)) return
    if (!state.currentHash || !gws || gws.readyState !== 1) return
    gws.send(JSON.stringify({ type: 'queue-nudge', sessionId: state.currentHash }))
  })
  // /btw 侧问卡收起：点 × 从内存表摘除并重渲暂态区。
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.sq-close') : null
    if (!btn || !messagesEl.contains(btn)) return
    const card = btn.closest('.side-q')
    const id = card ? +card.dataset.sq : 0
    const i = sideQs.findIndex((q) => q.id === id)
    if (i >= 0) { sideQs.splice(i, 1); renderTransient() }
  })

export {
  askSideQuestion,
  renderSettle,
  renderTransient,
}
