# Floria

便携版 Claude Code fork 的**源码构建区**所在仓库（独立 git 仓库根，远程 `bruce2431/Pj16-FloriaAgent`）。

## 仓库内容

- `src/` — CLI 与 Web 分别位于 `src/cli/` 和 `src/web/`（进程入口 `src/entrypoints/cli.tsx`）。浏览器应用维护在 `src/web/client/`，拼接生成 `src/web/public/app.js`；`public/` 也存放独立维护的静态资源，`src/web/gateway/` 负责 Web 传输与静态投送。
- `scripts/` — 构建与维护入口：`build.ts`（构建 + 编译期 feature 裁剪）、`bundle-web-modules.ts`（前端拼接器）、`gen-web-assets.ts`（资产内联）、`check-layering.ts`（`src/web/client/` 依赖分层校验器）、`init-neuron-project.ts` / `rebuild-neuron-index.ts`（神经元库维护）。
- `probes/` — 本地探针 `probe-*.ts`（秒级只读验证，`bun probes/probe-X.ts` 直跑）。
- `assets/` — 构建资源；`package.json` / `bun.lock` / `tsconfig.json` / `env.d.ts` — 构建环境。
- `temp/` — 临时产物落点（不入库）。

## 功能速览

- **单文件便携 exe**：`bun build --compile` 自包含单文件（CLI + 内置网关 + web 前端全打包），拷到任意目录运行；便携根标记 `.claude/.claude-portable`（不可移动/删除）让 settings/插件/记忆/凭据跟随 exe 文件夹；裸机首次启动在信任对话框选 yes 即在 exe 旁播种便携根（`maybeInitPortableRoot`）。
- **双等权前端，共同后端**：CLI（React/Ink REPL）与 web（网关静态托管单页）是同一会话引擎的两个等权前端；局域网 iPad/手机访问 `floria.local`（mDNS）远程使用。
- **设备配对授权**：新设备连入时授权门出一次性配对码，PC 端 `/server auth add <配对码>` 完成授权；票证持久化挂域 cookie，换网不重复授权。
- **实时处理折叠 + 回复操作条**：处理中折叠流式展开旁白/思考/工具步 + 「正在处理」实时计时；回复落地自动收起为「已处理 X」（计时定格），仅保留总结。回复操作条含复制（按块级标签还原原始 markdown）/ 用量明细面板（本轮+合计/缓存/模型）/ 时间。
- **动态模型定价**：`/cost` 与状态行按厂商官网价目页实时计价（官网未列才回落 models.dev 目录，都没有记 0、不套别的模型费率）；峰谷只对价目带 period 的模型生效（DeepSeek；周末 + 法定节假日自动抓取判空闲）。恢复会话的金额从转录派生重新计价、不落盘任何计数器。
- **视图卡片化 + chat ⇄ work 双模式**：web 主区一视图一卡（注册表 `views/registry.js`，`#chat-area` 为无形共享槽）；`floria·work` 为 Prism 式工作区——侧栏白卡 + 编辑/聊天下沉洞 + 预览常驻右栏 + 顶栏会话胶囊；编辑区统一 CodeMirror 6（markdown Live Preview + 代码高亮 + `- [ ]` 任务清单真复选框 + 选中敲 `*`/`` ` ``/`_`/`~` 成对包裹）+ 自动保存；右键编辑器可调限制行宽/行号/行距/行号间距（Obsidian 式，偏好全局记忆），LaTeX 编译报错行标红。
- **离线演示模式**：web 前端带 `?demo=1` 时以静态数据跑完整界面（拦 `/gateway/*`、内存态存储），供展示/截图不触真实会话；配套 `.claude/preview/floria-map/`「Floria 缩略图」预览卡以内嵌演示前端呈现组件树。
- **夜晚模式**：`<html data-theme>` 驱动，缺省跟随系统 `prefers-color-scheme`，手动切换写 `localStorage['floria-theme']`。
- **消息渲染增强**：数学公式 KaTeX（`$…$` / `$$…$$`，仅 web）、```chart 双段围栏（web 渲 html / CLI 显 ascii）、围栏代码块 codex 化（头栏 + 语法高亮 + 软换行）、轮次导航轨、底栏任务栏浮窗、全局统一滚动条。
- **上下文用量明细**：输入框旁圆环点开 `#ctx-panel`——分类堆叠条（总长 = provider 精确占比，内部按七类估算分色）+ 七类图例（系统与工具 / 用户消息 / 助手回复 / 思考 / 工具调用 / 工具结果 / 附件，各带 `~tokens` 与占窗口百分比）+ 缓存命中/写入/新鲜输入明细 + 自动压缩阈值线 + Top 工具/附件前 5。
- **带图/带文件消息全链**：web 端拖拽/粘贴上传图片（一次最多 9 张）与任意文件。图片走两条独立链——①**视觉上行**：底栏上传/粘贴**只进附件胶囊行**（不自动插正文），发送时拼 `[Image #N]` 占位 + base64 随消息上行；②**附件引用**：work 编辑卡与 `@` 浮窗引用把 `![](uploads/x)` 插进正文，编辑面（`.cm-att-img`）与消息面（`.msg .md-att-img`）都渲成**文字行高小图**。复制消息里的图片**带图本体**（全局 copy 拦截器写 `text/html` 分量）；胶囊缩略图、正文小图、消息内联图共用**同一个 lightbox**（点开大图、点空白/Esc 关闭）。CLI/web 双端渲染一致。
- **文件引用与 PDF 直读**：文件引用统一为标准 Markdown 行内链接 `` [`文件名`](路径:行号) ``（解析唯一真源 `@floria/cm6` 的 `parseFileLink`，编辑卡/底栏/消息区三处共用，可点击定位）。PDF 直读按端点能力闸门：`ProviderConfig.pdfDocuments` 声明才允许内联 base64 document 块（第三方 anthropic 兼容端点只接受 `file`/`text` source，不支持时 `FileReadTool` 前置报错）；已落盘的毒化转录在发送边界自愈——`normalizeMessagesForAPI` 按错误文案自动剔除 `document` 块，resume 后首个请求即不再重发坏块。
- **生图能力层（provider-neutral，`services/imagegen/`）**：按 `imageCapabilities[model].outputImage` 判定输出侧生图模型——会话模型即生图模型走**直连链**（请求经 fetch 覆写转生图核心），否则文本模型会话按运行态挂 **`ImageGeneration` 工具**编排生图（回落凭据池 `tools.image` 绑定的 provider，让只有 deepseek 的会话也能编排另一家的生图模型）。厂商协议差异只在 adapter（首个 `adapters/gemini.ts`）；展示链（所属项目 `_assets/` 落盘（会话截图和粘贴仅用所属节点 `.claude/file-ache/<sid>/`） + `![](文件名)` 回填 + `/gateway/file` + CLI/web markdown 渲染）全复用、零前端改动。
- **项目评论批注**：work 右栏评论 tab + 文件内选中「添加评论」，存 `<项目>/.claude/comments.json`，原文内联标记 + 定位回跳。
- **远程审批**：CLI 权限弹窗实时中继为 web 审批卡，iPad/手机可远程批准/拒绝，双端竞速先操作者生效。
- **会话间协作**：发现走只读 `ListPeers`（网关在线读网关目录，否则扫本地转录 + `.claude/sessions`，按更新时间取前 10，可 `query` 过滤标题），发送走 `SendMessage` 的 peer 分支（`to` 认 sid 整串精确即直投；带 `new_session/project/model` 经网关冷启新会话并投递首条消息，仅纯文本；跨项目 sid 由用户 `[@会话:标题|sid]` 令牌或 `new_session` 回执提供）；接收侧与本地 user 消息同构落盘、同路入队，气泡外带一行来源灰字。
- **组员协作规范与模型默认**：TeamCreate 提示词明确「能交组员就交组员」——组长留上下文做协调、决策与最终整合，交办附验收判据与冻结接口；先建队再 spawn、逐个顺序 spawn（并发 spawn 会抢写共享团队配置文件而丢成员）。组员与内置子代理（Explore、claude-code-guide、statusline-setup、Magic Docs）不再硬编码 Claude 模型：未指定时跟随全局默认模型（`/model` 的 Default 链），`teammateDefaultModel` 未设或选 Default 即全局默认；small-fast、`getBestModel`、insights 分析、memdir 选择器与 TeamCreate 组长兜底同链。
- **组员会话卡（右侧浏览器）**：侧栏「子代理会话」卡在场期间轮询转录（运行中 2s / 其余 5s），按签名去重并保留滚动位置与「已处理」折叠态；组员卡附输入栏，经 `POST /gateway/subagent/message` 路由到在线 CLI 注入组员消息队列（插话折进「已处理」），标签初始显示「<名称>的消息」；子代理转录只读。
- **项目个性化预览（多卡片）**：项目产物（架构图/可视化页）落 `<项目>/.claude/preview/`，由网关静态托管，web 项目预览页内直接查看；`preview.json` 可申报外部卡片（`cards`）与浮窗动作（`quoteActions`），preview 目录下的 `<id>/card.json` 则把预览拆成**多张独立卡**（各自 `title`/`entry`/`order`/`default`，宿主顶栏一卡一枚 tab，卡间经 `floria-wk-card-switch` 跳转）；无卡表项目沿用单页，传统 `index.html` 单页同样作为一枚应用纳入管理。**卡级服务器**：每卡可在 `card.json` 声明自己的 `backend`（进程键 `label::<id>`，`/gateway/backend?card=` 拉起，`/backend/<label>/<首段>/` 反代），打开工具栏即按**已启用卡**逐张预热；启用态载体 = 卡目录 `.disabled`（传统页 = preview 根 `.disabled`），停用卡不出页签、不预热也不拉起。**改动自动刷新**：网关 `fs.watch` 监听 preview 目录，250ms 去抖经 SSE 广播 `preview-changed`——单卡文件改动只重载该卡帧；`card.json` 变更/增删文件则重拉卡表重挂全部帧。卡片 `icon` 支持图标表键或卡页目录内相对图片（`logo.svg` 等）。预览页可向「+」浮窗与 `@` 搜索**注册可提及元素**（`preview.json`/`card.json` 的 `elements[]`，按来源一分区一入口；全局卡可用 `elementsScope` 选择性暴露给指定项目）。
- **插件 / 技能 / 应用启停**：管理页（chat 侧栏插件 tab；work 侧栏「插件」第三态，内容仍在下沉区）对已安装插件、技能与预览应用提供真开关，状态 = 目录内 `.disabled`——加载侧整条跳过、watcher 热生效，不写 settings.json 也不改 plugin.json/SKILL.md；work 插件页复用 `@floria/web` 的 `mgr` 组件族，只列项目已安装个人项。网关启动时自动拉起全局根中已启用的服务器；应用与外部卡启用后即在后台常驻预载（隐藏待命），切换只做显隐、不重载 iframe；work 右侧工具栏的开合状态只在同一网关进程运行期内保持（重启后默认折叠）。
- **WebSearch 本地多后端**：纯客户端五后端（searxng / brave / tavily / exa / deepseek），密钥走凭据池 `webSearch` 段。
- **神经元知识库（NEURON_RAG，默认关，显式 `--feature=NEURON_RAG` 开启）**：BGE 本地嵌入 + `recall`/`remember` 内置工具 + leiden 社群认知形成链，全链 TS 化进 exe，无 python 子进程；全项目 `Neuron-PjN` 三层库 + 认知管线（mem→cog→社群命名）。
- **web 前端分层治理**：`src/web/client/` 模块源码经拼接器生成单文件 `src/web/public/app.js`；`scripts/check-layering.ts` 校验依赖方向（core/engine/feature 分层），`--strict` 只对真违规非零。

## 构建与部署

- 命令（在本仓库根目录执行）：`bun install` / `bun run dev`（源码直跑）/ `bun run build:dev`（dev 构建，默认含内置网关，构建与发布统一用本命令）/ `bun run compile`（正式编译 `dist/cli-<ts>.exe`）。
- 产物：dev 构建直出**项目根**（`Pj16-CodeAgent构建/`）`cli-dev-<YYYYMMDDHHMMSS>[-<flag>].exe`，正式编译出 `dist/cli-<YYYYMMDDHHMMSS>.exe`。**带时间戳是强制规范，不允许覆盖**（不设固定名副本）。
- 部署：构建完成即已在项目根，直接用带时间戳的产物 exe 启动，**重启会话/网关进程才生效**（web 前端资源内嵌进 exe，换 exe 即换前端）。

## 版本控制（git）

- 本目录即仓库根，远程 `bruce2431/Pj16-FloriaAgent`；`node_modules/`、`.codegraph/`、`dist/`、`temp/`、`*.exe`、`.env*` 由 `.gitignore` 排除。
- **GitHub Release 发布**：tag 与版本串格式 = `v<X.Y.Z>+<YYYYMMDD>.t<UTC时分秒>.sha<HEAD 8 位>`。构建元数据必须挂 `+` 不挂 `-`——`-` 是 SemVer 的 pre-release 段（语义「该版本的预发布」，优先级还低于该版本本身），会把已发布正式版标成自相矛盾的预发布；`+` 是 build metadata，不参与优先级比较。`X.Y.Z` 取 `package.json` 的 `version`，dev 构建版本串 = `<version>+<构建元数据>`（`scripts/build.ts` `getDevVersion`）。**Release 标题 = 裸 tag 名**（不另起游离标题）；notes = 功能一句话 + 缺陷一行（不写「现象→根因→修法」叙事）。**递增按改动性质走标准 SemVer**：不兼容 → MAJOR、新功能 → MINOR、纯修复/调参 → **单独切 PATCH（末位 +1，不并入功能版）**。流程 = commit+push → 按该 HEAD 构建 exe → 建同名 tag → Release → 附该次构建的 exe 为 asset（产物带时间戳，不覆盖）。远程 `github.com:443` 不通时走 REST（推送模板 `Neuron-Pj16/l3.raw/files/20260922140000-push-via-api.py`）。
