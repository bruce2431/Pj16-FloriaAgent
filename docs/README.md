# docs/ 文档库索引

> 本库是 Floria 仓库（源码构建区 + 权威标准）的权威文档库，按读者主题分层。`docs/` 随本仓库属 git 跟踪内容。
> 各件头部自带互链；本件只做地图、阅读顺序与源码/进程归属总览，机制细节仍归各主题件。

## 文档地图

| 文件 | 主题 | 一句话 |
|---|---|---|
| [standards.md](standards.md) | 权威规则 | skill/plugin/MCP/changelog/工作区/审批等全部约定，与 CLAUDE.md 冲突时以此为准 |
| [build.md](build.md) | 构建与 flag | 构建调用与参数/产物规范/前端内嵌打包 cache-busting + 92 个 feature flag 分类总表（工具/技能/插件/命令四类已分表到下述三件） |
| [tools.md](tools.md) | 工具 | 工具全量清单 + 工具类 feature flag |
| [commands.md](commands.md) | 斜杠命令 | 命令全量清单 + 命令类 feature flag |
| [skills-plugins.md](skills-plugins.md) | 技能与插件 | 内置/工作区技能、插件全量清单 + 技能类、插件类 feature flag |
| [glossary.md](glossary.md) | 术语表 | web/CLI 双前端 UI 实体规范名 ↔ 实际 DOM 码对照 + SSE 信号族 |
| [core.md](core.md) | 源码核心机制 | 便携配置根/wire protocol 与 openai-chat 适配器/生图能力层/会话平铺/插件双发现/沙箱权限/自愈日志/神经元 NEURON_RAG/WebSearch 多后端/动态定价/队列催办/工具循环熔断/反应式压缩/会话间协作 |
| [gateway.md](gateway.md) | 网关服务 | API 前缀/认证配对/mDNS/预览容器（含 §6.7 预览多卡片 card.json 扫描）/反代/独立会话进程链/审批中继/会话间通信路由/神经元可视化与文件树·评论端点 |
| [web-ui.md](web-ui.md) | web 前端链路 | 路由/首条消息事务链/session-delta/打断收口/两层消息流占位/渲染与交互定案（§1-§81；含视图卡片化 §41-§42、chat/work 双模式 §43、CM6 编辑区 §54、评论批注 §55、夜晚模式 §56、KaTeX §57、§58 右栏工具页与预览多卡片、围栏代码块 codex 化 §59、统一滚动条 §60、图形化解释口径 §66、源码-渲染-复制协议 §67、work 槽状态模型 §68、工作区根=一等项目 §69；§70-§81 含 work 文件查看器/编辑器与顶栏等） |

## 源码结构与进程归属

### CLI 与 Web 对照

| 职责 | CLI 侧 | Web 侧 | 对应关系 |
|---|---|---|---|
| 入口装配 | [`cli.tsx`](../src/entrypoints/cli.tsx) → [`main.tsx`](../src/main.tsx) → [`replLauncher.tsx`](../src/replLauncher.tsx) | [`app.js`](../src/web/client/app.js) 启动序列 + [`chat/route.js`](../src/web/client/chat/route.js) | 等价：装配 + 事件绑定 |
| 渲染底座 | `src/ink/` 自研 reconciler + screen + termio | 浏览器 DOM + `src/web/public/`（index.html / styles.css） | 各自原生，无共享 |
| 界面组件 | `src/screens/REPL.tsx` + `src/components/` | `src/web/client/` 的 chat / sidebar / inputbar / views | 结构同构、实现独立 |
| 状态与端口 | `src/state/` + `src/context/` + REPL 内部 state | `engine/state.js` + `engine/registry.js` + `setXxxPorts` 注入 | Web 靠端口注入解耦 |
| 输入交互 | `components/PromptInput` + `useInput` | `inputbar/`（send / mention / model-select / approval） | 同功能两写 |
| 客户端传输 | `src/cli/transports/`（仅远程 CCR 方向）+ `utils/gatewayClient.ts`（WS） | `engine/gateway.js` + `engine/live-connection.js`（WS + SSE） | 角色相同、链路不同 |
| 服务端 | 无 | `src/web/gateway/` | Web 独有长驻网关 |
| 非交互输出 | `src/cli/print.ts` + `structuredIO.ts` | 无对应 | CLI 独有 |
| 会话业务内核 | `QueryEngine.ts` + `src/utils/`（两侧共用） | 同左（网关侧调用） | 单份实现 |

### CLI 界面源码构成（分层）

```
entrypoints/cli.tsx          三叉：--gateway 快路径 / headless / 交互
  └ main.tsx                 交互主入口，多处 launchRepl
      └ replLauncher.tsx     <App><GatewayControlBridge/><REPL/></App>
          ├ src/ink.ts       render() 包 ThemeProvider → src/ink/ 自研 reconciler
          ├ components/App   FpsMetrics > Stats > AppState Provider
          ├ screens/REPL.tsx 5285 行：会话/工具/模式状态机 + 命令编排 + 主屏 JSX
          │   ├ components/  Messages/PromptInput/FullscreenLayout/权限请求…
          │   └ hooks/       useCommandQueue/useMainLoopModel/useCanUseTool…
          └ 数据与命令层     QueryEngine.ts、utils/processUserInput、messageQueueManager、
                             conversationDisplay、gatewayClient、gatewayUsage/FilesSnapshot
```

`REPL.tsx` 同时承担状态机与渲染，非纯视图；Web 端只能复用其规则层，不能整体迁移。

### src/ 一级目录（进程归属）

```
web/           [后端进程] 长驻网关：client/ 浏览器源码、public/ 静态产物、gateway/ HTTP·WS·SSE
entrypoints/   [进程入口] 三叉：--gateway（后端）/ headless / 交互
cli/           [CLI 非交互] headless print、SDK 结构化 IO、远程 transports、子命令 handlers
remote/        [CLI 非交互] 远端会话 WebSocket 客户端
upstreamproxy/ [CLI 非交互] CONNECT-over-WS 代理中继（CCR 方向）
jobs/          [CLI 非交互] 模板任务入口
screens/       [CLI 交互] REPL / Doctor / ResumeConversation 整屏
components/    [CLI 交互] TUI 组件库
ink/           [CLI 交互] 渲染底座：reconciler/screen/frame/layout/termio
native-ts/     [CLI 交互] yoga flexbox 的 TS 移植，供 ink/layout
hooks/         [CLI 交互] React hooks（队列/模型/权限/桥）
state/         [CLI 交互] AppState 全局状态存储
context/       [CLI 交互] stats/fpsMetrics/notifications 上下文
keybindings/   [CLI 交互] 键位表、解析与校验
vim/           [CLI 交互] 输入框 vim 模式
buddy/         [CLI 交互] 终端看板助手
coordinator/   [CLI 交互] 后台任务对话框使用的协调者模式
server/        [CLI 交互] direct-connect 会话管理（REPL hook）
assistant/     [CLI 交互] 会话历史 hook
voice/         [CLI 交互] 语音输入
outputStyles/  [CLI 交互] 输出样式
moreright/     [CLI 交互] 提示文案
bridge/        [CLI 共用] 远端会话桥：headless print 与 REPL 都用
utils/         [CLI 共用] 消息加工、会话、gatewayClient、定价等业务基元
tools/         [CLI 共用] 工具实现与权限判定
services/      [CLI 共用] API 客户端、MCP、分析、设置同步
commands/      [CLI 共用] 斜杠命令实现与补全
tasks/         [CLI 共用] 后台任务与远端代理任务
bootstrap/     [CLI 共用] 启动引导与早期状态
constants/     [CLI 共用] 提示词静态片段与阈值
memdir/        [CLI 共用] CLAUDE.md 记忆目录加载
migrations/    [CLI 共用] 配置迁移
schemas/       [CLI 共用] 配置/输入 schema
plugins/       [CLI 共用] 内置插件注册表
types/         [共用] 类型定义与 protoc 生成件
vendor/        [共用] 第三方二进制（内嵌 ripgrep 等）
```

- 仅 `web/` 属后端进程；其余均属 CLI 进程，交互与非交互是同一 exe 的两个启动分支。
- `--gateway` 快路径只加载 `src/web/localGateway.ts`，不初始化 REPL/React/上报；无目录被两侧进程同时加载。
- 根级装配与契约文件：`main.tsx`、`replLauncher.tsx`、`ink.ts`、`QueryEngine.ts`、`Tool.ts`、`tools.ts`、`commands.ts`。

## 阅读顺序与优先级

- **规则冲突判定**：`docs/standards.md` > 各项目 CLAUDE.md > 本库其它件。
- **新会话上手**：本件 → [glossary.md](glossary.md)（对齐交流用词）→ 按任务读对应主题件。
- **改码前必查**：涉及构建 → [build.md](build.md)；涉及网关/认证/容器 → [gateway.md](gateway.md)；涉及 web 交互 → [web-ui.md](web-ui.md)；涉及源码核心机制 → [core.md](core.md)。各件头部均注明「改动以下机制时必须同步更新本文」。

## 维护约定

1. **规则 vs 机制分家**：约定/标准留 standards.md；链路机制按服务边界拆 gateway.md / web-ui.md；构建与 flag 独立成 build.md。
2. **重复内容归并**：同一事实只保留一份，其余改交叉链接。
3. **只写现状**：文内只描述当前实现与不变量；历史沿革、发布版本、事故过程归神经元 LOG 层（项目根不再有 LOG.md），不入本库。
4. **改码必同步**：代码改动与对应文档更新同等级，缺一不算任务完成。
