// 事件绑定（mountWork）与启动一次（initWork）。（符号经单 IIFE 共享作用域可见）
import { activeWorkLabel } from '../../core/util.js'
/* @module sidebar/work/work-mount.js */
  // ---------- 事件 ----------
  function mountWork() {
    // 卡片→宿主：预览卡点「跳源码」→ 打开文件并滚到行；报错标记同链。
    cardBus.setSourceOpener({
      open: async (p, line) => {
        await openWorkFile(p)
        if (line) wkEdScrollToLine(line)
      },
    })
    cardBus.setSourceMarker({
      mark: async (p, marks) => {
        if (!marks.length) { wkEdSetErrMarks('', []); return }
        // 先存 store（pending）：当前在别的文件时旧文档不清、不标；openWorkFile 换完文档后 renderEdBody
        // 按 store 自动回填，跨文件跳转标红不丢。
        wkEdSetErrMarks(p, marks)
        await openWorkFile(p)
        wkEdSetErrMarks(p, marks)
        wkEdScrollToLine(marks[0].l0)
      },
    })
    // 编辑区对宿主/其它卡的公开动词：scroll{path,line} / reveal{path} / locate / state。
    cardBus.registerInlineCard({
      instanceId: 'floria-work',
      ns: 'floria-work',
      cmds: ['scroll', 'reveal', 'locate', 'state'],
      handlers: {
        reveal: async (a) => {
          if (!state.workProj && state.sessionProject) await selectProject(state.sessionProject, { navigate: false })
          if (!state.workProj) throw new Error('没有当前项目')
          const raw = String((a && a.path) || '').replace(/\\/g, '/')
          const pre = state.workProj + '/'
          const path = raw === state.workProj ? '' : raw.startsWith(pre) ? raw.slice(pre.length) : raw
          return revealWorkDir(path)
        },
        scroll: async (a) => {
          const label = activeWorkLabel()
          if (!label) throw new Error('没有当前项目')
          const raw = String((a && a.path) || '').replace(/\\/g, '/')
          if (!raw) throw new Error('缺少文件路径')
          const pre = label + '/'
          const path = raw === label ? '' : raw.startsWith(pre) ? raw.slice(pre.length) : raw
          const line = Number(a && a.line) || 0
          await openWorkFile(path)
          if (line) wkEdScrollToLine(line)
          return { path, line }
        },
        locate: () => ({ file: state.workFile || '', project: activeWorkLabel() }),
        state: () => ({ project: activeWorkLabel(), file: state.workFile || '' }),
      },
    })
    registerWorkRows()
    $('recent-plus').innerHTML = I.dshPlus
    cmtSetHooks({
      openFile: (p, id) => {
        wkCmtScrollId = id || ''
        openWorkFile(p)
      },
      refreshMarks: cmtApplyMarks,
    })
    // 顶栏 tab 条：聊天胶囊（激活/关闭）、文件 pill（打开/关闭）。
    $('chat-tb-tabs').addEventListener('click', (e) => {
      const cap = e.target.closest('[data-wkchat]')
      if (cap) {
        if (e.target.closest('.wk-tb-x')) { wkCloseTab(cap.dataset.wkchat); return }
        state.wkMainTab = 'chat'
        const hash = wkKeyHash(cap.dataset.wkchat)
        if (state.currentHash !== hash) navigate(hash ? '#/' + encodeURIComponent(hash) : '#/')
        applyPanes()
        return
      }
      const b = e.target.closest('[data-wkftab]')
      if (!b) return
      const fp = b.dataset.wkftab
      if (e.target.closest('.wk-tb-x')) { closeWkFile(fp); return }
      openWorkFile(fp)
    })
    // 顶栏胶囊的右键 / 长按浮窗：会话胶囊 / 文件 pill 共用侧栏同一份菜单 spec。
    registerRowMenu({
      sel: '[data-wkchat]',
      key: (el) => el.dataset.wkchat || null,
      ...sessionRowMenuSpec((el) => wkKeyHash(el.dataset.wkchat), () => false, renderTopbar),
    })
    registerRowMenu({
      sel: '[data-wkftab]',
      key: (el) => el.dataset.wkftab || null,
      ...fileRowMenuSpec((el) => ({ path: el.dataset.wkftab, dir: false })),
    })
    // 会话 / 文件 并列 tab：同一内容区互斥切换
    $('recent-tab-chats').addEventListener('click', (e) => {
      e.stopPropagation()
      state.sbTab = 'chats'
      applySidebarTab()
    })
    $('recent-tab-files').addEventListener('click', (e) => {
      e.stopPropagation()
      state.sbTab = 'files'
      applySidebarTab()
      renderFileSection()
    })
    // 加号：会话 tab = 新建对话（回首页）；文件 tab = 新建文件/文件夹/上传菜单
    $('recent-plus').addEventListener('click', (e) => {
      e.stopPropagation()
      if (state.sbTab !== 'files') {
        navigate('#/')
        if (isMobile()) setPanel(false)
        return
      }
      const pop = $('wk-new-pop')
      const willShow = pop.hidden
      hideWkPops()
      pop.hidden = !willShow
    })
    $('wk-new-pop').addEventListener('click', (e) => {
      e.stopPropagation()
      const nb = e.target.closest('[data-wknew]')
      if (!nb) return
      $('wk-new-pop').hidden = true
      wkNewPick(nb.dataset.wknew)
    })
    // 文件树整块由 innerHTML 重渲 → 事件委托在容器上。
    $('wk-body').addEventListener('click', (e) => {
      const d = e.target.closest('[data-wkdir]')
      if (d) {
        const p = d.dataset.wkdir
        const li = d.closest('.wk-li')
        if (wkOpen.has(p)) {
          // 收起：先移除 open 让网格行过渡到 0fr，动画结束后再重渲（顺带释放子树 DOM）。
          wkOpen.delete(p)
          if (li && li.classList.contains('open')) {
            li.classList.remove('open')
            setTimeout(renderFileSection, 300)
          } else {
            renderFileSection()
          }
        } else {
          // 展开：重渲出子树后给该行补一次 0fr→1fr 入场动画。
          wkOpen.add(p)
          renderFileSection()
          const next = [...$('wk-body').querySelectorAll('[data-wkdir]')].find((el) => el.dataset.wkdir === p)
          const nli = next && next.closest('.wk-li')
          if (nli) {
            nli.classList.add('wk-anim')
            nli.addEventListener('animationend', () => nli.classList.remove('wk-anim'), { once: true })
          }
        }
        return
      }
      const f = e.target.closest('[data-wkfile]')
      if (f) openWorkFile(f.dataset.wkfile)
    })
    // 文件树拖拽移动。
    let wkDragPath = ''
    let wkDndEl = null
    const body = $('wk-body')
    const dropDir = (e) => {
      const row = e.target.closest ? e.target.closest('[data-wkdir]') : null
      return row ? row.dataset.wkdir : ''
    }
    const canDrop = (from, dir) =>
      from !== dir && !dir.startsWith(from + '/') && from.split('/').slice(0, -1).join('/') !== dir
    const dndMark = (el) => {
      if (wkDndEl === el) return
      if (wkDndEl) wkDndEl.classList.remove('wk-dnd')
      wkDndEl = el
      if (el) el.classList.add('wk-dnd')
    }
    body.addEventListener('dragstart', (e) => {
      const row = e.target.closest ? e.target.closest('[data-wkfile],[data-wkdir]') : null
      if (!row) return
      wkDragPath = row.dataset.wkfile || row.dataset.wkdir
      e.dataTransfer.setData('text/plain', wkDragPath)
      e.dataTransfer.setData('application/x-floria-wktree', JSON.stringify({ path: wkDragPath, dir: row.hasAttribute('data-wkdir') }))
      // 树内移动用 move、拖到底栏用 copy：copyMove 二者皆可（effectAllowed=move 会让底栏 copy 被浏览器拒收）
      e.dataTransfer.effectAllowed = 'copyMove'
    })
    body.addEventListener('dragover', (e) => {
      if (!wkDragPath) return
      const dir = dropDir(e)
      if (dir == null || !canDrop(wkDragPath, dir)) { dndMark(null); return }
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      dndMark(e.target.closest('[data-wkdir]') || body)
    })
    body.addEventListener('dragleave', (e) => {
      if (!body.contains(e.relatedTarget)) dndMark(null)
    })
    body.addEventListener('drop', (e) => {
      const from = wkDragPath
      wkDragPath = ''
      dndMark(null)
      if (!from) return
      const dir = dropDir(e)
      if (dir == null || !canDrop(from, dir)) return
      e.preventDefault()
      wkTreeMove(from, dir)
    })
    body.addEventListener('dragend', () => { wkDragPath = ''; dndMark(null) })
    // 编辑卡内链接点击
    const edHost = $('work-editor')
    edHost.addEventListener('mousedown', (e) => {
      if (!wkEditorLinkTarget(e.target)) return
      e.preventDefault()
      e.stopPropagation()
    }, true)
    edHost.addEventListener('click', (e) => {
      const a = wkEditorLinkTarget(e.target)
      if (!a) return
      e.preventDefault()
      e.stopPropagation()
      wkOpenEditorLink(a)
    })
    // Ctrl+S 立即保存
    $('work-editor').addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      if (e.key.toLowerCase() === 's') {
        e.preventDefault()
        wkEdSave({ manual: true })
      }
    })
    // 外部改动提示条
    const remoteSave = $('wk-ed-remote-save')
    if (remoteSave) remoteSave.addEventListener('click', () => { wkLiveKeepLocal() })
    const remoteLoad = $('wk-ed-remote-load')
    if (remoteLoad) remoteLoad.addEventListener('click', () => { wkLiveTakeRemote() })
    // 点空白收起侧栏浮层
    document.addEventListener('click', (e) => {
      const inRowMenu = !!e.target.closest('.row-menu-pop')
      if (!inRowMenu) hideWkPops()
    })
    // 后台标签页不做对账；切回前台立刻补一次。
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return
      workAutoTick()
      wkLiveTick(false)
    })
  }

  // 启动一次：恢复持久化状态 → 绑定事件 → 落地（绑定先于渲染）。
  function initWork() {
    loadWork(WORK_SLOT_DEF)
    reconcileWorkSurface()
    hydrateExtCards(state.workProj)
    mountWork()
    applySidebarTab()
    applyPanes()
    startWorkAuto()
    startWorkLive()
  }
