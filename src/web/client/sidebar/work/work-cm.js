// 编辑区 CodeMirror 引擎适配层：CM6 能力全在 @floria/cm6 包（window.FloriaCM6.createWorkEditor），
// 本件只保留宿主状态（文件/脏态/保存基线/评论面板）并把包实例包装成既有 wkEd* 符号，供 work-editor.js 等调用。
import { setAssetFreshBusyHook } from '../../engine/live.js'
/* @module sidebar/work/work-cm.js */
  // ---------- 编辑区宿主状态（主区左栏） ----------
  // 所有可编辑文本文件（markdown 与代码/纯文本一视同仁）都是常驻 CodeMirror 6 编辑器：整篇恒可编辑，
  // 无阅读/编辑两态、无模式按钮；markdown 走 Obsidian 式 Live Preview，其余按扩展名加载语言高亮。
  // 真源 = EditorView.state.doc（wkEdText 仅作上次落盘基线）。
  // 编辑卡当前只读（WK_EDIT_READONLY）：仅查看，不接受输入、不落盘；恢复编辑时落盘只认 Ctrl+S。
  let wkEdFile = ''     // 已载入编辑缓冲的路径（与 wkEdMeta/wkEdText 同拍）；'' = 未载入
  let wkEdMeta = null   // { isImg, editable, msg? }；null = 未载入
  let wkEdText = ''     // 上次落盘/读入的文件正文（实时真源在编辑器 doc；保存基线）
  let wkEdMtime = null  // 读侧 ETag 解析的 mtime（毫秒），写回冲突基线；null = 无
  let wkEdDirty = false
  let wkEdTimer = 0
  let wkEdSaving = false
  let wkEdConflict = false
  let wkCmtScrollId = '' // 评论面板定位跳转待消费的评论 id（渲染完原文标记后滚到该行）
  let wkEdPendingDoc = null // 待灌入编辑器的新文档（readFile 置位；renderEdBody 消费后清空）

  function fileUrl(p) {
    return apiUrl(`/gateway/file?label=${encodeURIComponent(state.workProj)}&path=${encodeURIComponent(p)}`)
  }

  // ---------- 编辑器显示偏好（限制行宽 / 行号 / 行距 / 行号间距 / 显示输入栏） ----------
  // 全局一套、localStorage 记忆：所有文件与项目共用，刷新/重开保持。档位名由包内映射到实际值。
  // input 只归宿主（底栏单例挂载，见 work-layout.js 的 applyWkEdInput），包内 normalizePrefs 会忽略它。
  const WK_ED_PREF_KEY = 'floria.wkEditorPrefs'
  const WK_ED_PREF_DEF = { width: true, lines: true, lineHeight: 'normal', gutterGap: 'normal', input: false }
  function wkEdPrefsLoad() {
    try {
      const p = JSON.parse(localStorage.getItem(WK_ED_PREF_KEY) || '{}')
      return { ...WK_ED_PREF_DEF, ...(p && typeof p === 'object' ? p : {}) }
    } catch (e) { return { ...WK_ED_PREF_DEF } }
  }
  let wkEdPrefs = wkEdPrefsLoad()
  function wkEdGetPrefs() { return { ...wkEdPrefs } }
  // 部分更新：先落 localStorage 再交包内 reconfigure（view 未建时只记状态，建 view 时生效）。
  function wkEdSetPrefs(patch) {
    wkEdPrefs = { ...wkEdPrefs, ...(patch || {}) }
    try { localStorage.setItem(WK_ED_PREF_KEY, JSON.stringify(wkEdPrefs)) } catch (e) {}
    wkEditor.setPrefs(wkEdPrefs)
    return wkEdPrefs
  }

  // 编辑卡只读开关：暂时关闭编辑功能（可看不可改）；恢复编辑时置 false 并重建 view 所在页面。
  const WK_EDIT_READONLY = true

  // ---------- CM6 引擎实例（包内惰性建单 view，跨文件复用） ----------
  const wkEditor = FloriaCM6.createWorkEditor({
    prefs: wkEdPrefs,
    apiUrl: (p) => apiUrl(p),
    getWorkProj: () => state.workProj,
    getWorkFile: () => wkEdFile,
    isEditable: () => !WK_EDIT_READONLY && !!(wkEdMeta && wkEdMeta.editable),
    mdInlineText: (nodes) => mdInlineText(nodes),
    getCanvasExt: (CM, hlStyle) => wkCvExt(CM, hlStyle),
    onUserEdit: () => { wkEdDirty = true; wkEdState(); wkEdScheduleSave() },
    paste: {
      clipboardFiles: (cd) => clipboardFiles(cd),
      clipboardImageUrls: (html) => clipboardImageUrls(html),
      addImageFiles: (f, t, wf) => addImageFiles(f, t, wf),
      addUploadFiles: (f, t, wf) => addUploadFiles(f, t, wf),
      addImageUrls: (u, t, wf) => addImageUrls(u, t, wf),
    },
  })

  // 资产版本漂移不强刷（engine/live.js checkAssetFresh）：编辑区有打开文档或未保存改动 ⇒ 只 toast，
  // 不 location.reload()，避免打断正在编辑的正文。
  setAssetFreshBusyHook(() => !!(state.workFile || wkEdDirty))

  // 当前正文真源文本 = 编辑器文档（无编辑器则回退基线）。
  function wkEdDocText() {
    const view = wkEditor.getView()
    return view ? view.state.doc.toString() : wkEdText
  }
  function wkEdEnsureView() { return wkEditor.ensureView() }
  function wkEdSetLang(path) { wkEditor.setLang(path) }
  function wkEdSetDoc(text) { wkEditor.setDoc(text) }
  // 外部磁盘内容落进编辑器（最小段替换 + 不进 undo 栈 + 不记脏）；false = IME 组合中，调用方下轮重试
  function wkEdApplyRemote(text) { return wkEditor.applyRemote(text) }
  function wkEdApplyMarks(marks) { wkEditor.applyMarks(marks) }
  function wkEdApplyErrMarks(marks) { wkEditor.applyErrMarks(marks) }
  function wkEdScrollToLine(n) { wkEditor.scrollToLine(n) }
  function wkEdQuoteLines(range) { return wkEditor.quoteLines(range) }
  function wkEdInvalidatePathCache() { wkEditor.invalidatePathCache() }
  function wkEdGetView() { return wkEditor.getView() }

  // 去抖自动保存（冲突未决时暂停，交 Ctrl+S 显式处置，避免覆盖外部改动）。
  // 暂时停用（WK_AUTOSAVE=false）：编辑只置脏，唯一落盘入口 = Ctrl+S。
  // 2026-10-25 补回：CM6 包化（v3.45.0）把本函数连同 updateListener 一起删了，而 onUserEdit 与
  // wkEdSave 结尾仍在调用 ⇒ 每次编辑抛 ReferenceError，自动保存永不排程（iPad 无 Ctrl+S 则完全无法落盘）。
  function wkEdScheduleSave() {
    if (!WK_AUTOSAVE) return
    if (wkEdConflict) return
    if (wkEdTimer) clearTimeout(wkEdTimer)
    wkEdTimer = setTimeout(() => { wkEdTimer = 0; wkEdSave({}) }, WK_SAVE_MS)
  }
