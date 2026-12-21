# 引擎驱动与多渲染消费契约（v1.1）

- 范围：`engine/` 驱动库（`index.mjs`、`cdp.mjs`、`page-scripts.mjs`）、共享渲染适配器（`surface.mjs`）与调用方（Web 侧栏 / GUI 侧栏 / agent 工具）共同遵守的接口。
- 引擎：`lexmount/moli`（CDP）；备选 `h4ckf0r0day/obscura`。

## 1. 驱动库入口

- 导入：`engine/index.mjs`，导出 `createEngine(options)`、`createDriver(options)`（同函数）、`default(options)`。
- 入参：`{ exePath?, port?, profileDir?, cdpUrl?, logger?, pid? }`。有 `cdpUrl` 直连，无则读 `http://127.0.0.1:<port>/json/version` 的 `webSocketDebuggerUrl`。驱动只管 CDP，不拉起/不停止引擎进程。
- 返回：`{ call(cmd, args) -> Promise<{ok:true,result}|{ok:false,error:{code,message}}>, dispose() }`。`call` 不抛异常；未注册命令回 `E_INTERNAL`。
- 引擎进程由宿主拉起：`moli.exe serve --lazy --resource --screencast-interval-ms 100 --host 127.0.0.1 -p <port> -P <profileDir>`。
- 引擎卡登记：持卡 WS 向网关 `/ws` 报 `card-caps`：`{instanceId, label:'@engine', kind:'engine', ns:'floria-engine-browser', cmds:[...], ready:true}`；调用方经 `POST /gateway/card-call`（`{cmd,label:'@engine',args,timeoutMs}`）或 WS `card-call/card-result`。

## 2. 页面模型

- `Space`（可选分组，缺省 `default`）：`tab.create{space?}` 归属；`space.list` → `{spaces:[{name,tabs:[Tab]}]}`；`space.close{name}` → `{closed:[tabId],activeTabId}`。
- `Tab`：`{tabId,label,space,url,title,loading,canGoBack,canGoForward,active,viewport:{width,height,dpr},error?}`；`label` 按 `p1,p2…` 递增，`tabId` 按 `t1,t2…` 递增。
- 导航与视口：`page.navigate{tabId,url,timeout?}`、`page.back`、`page.forward`、`page.reload`、`page.viewport{tabId,width,height,dpr?}`。
- 生命周期：`tab.create{url?,label?,space?}`、`tab.list`、`tab.close{tabId}`、`tab.activate{tabId}`、`state`（`{engine:{version,pid,port,ready},tabs,activeTabId}`）。
- URL 白名单：只放行 `http:`、`https:`、`about:blank`，其余 `E_NOT_ALLOWED`。
- 前进/后退基于 `Page.getNavigationHistory`；`about:blank` 不入可后退项。

## 3. 观测与元素引用

- `page.snapshot{tabId,scope?:"viewport"|"full_page"|"subtree",root?:refId,includeStableLocator?:bool,includeActionMarks?}` → `{content,refs}`。
  - `content`：缩进文本树，节点行形如 `button "Click JS" [ref=1, loc=role:button[name="Click JS"]]`；文本行 `text "…"`；iframe 行带 `url=` 并向下展开同源子树。
  - `refs[]`：`{refId,role,name,frameProvenance:"page"|"frame"|"unknown",loc?}`。
  - `scope=viewport` 只收视口内节点（先触发一次布局发布）；`scope=subtree` 以 `root=@ref` 为根。
  - `loc` 仅在唯一定位时输出：优先 `loc=role:<role>[name="…"]`，其次 `loc=css:…`；`includeStableLocator=false` 时省略。
  - `includeActionMarks` 接受但当前不渲染（无 agent 光标层）。
- 引用生命周期：同文档内按节点身份（documentId + 节点 uid）保持 refId 稳定；整页导航或 `page.cdp` 后旧引用失效，再操作回 `E_STALE_REF`；引用编号不回退。
- `target` 统一解析：`@ref`、`ref=N`、`loc=css:<sel>`、`css=<sel>`、`loc=role:<role>[name="…"]`、`loc=role:<role>[name*="…"]`、`loc=href:<值>`、`text=<值>`、`text="<值>"`（精确区分大小写）、`xpath=<expr>`、裸 CSS。必须唯一匹配：无命中 `E_TARGET_NOT_FOUND`，多命中 `E_TARGET_AMBIGUOUS`。

## 4. 操作、等待与回执

- 元素操作：`page.click{tabId,target,button?,clickCount?,modifiers?,label?}`、`page.hover`、`page.fill{value}`、`page.press{key,target?}`、`page.select{value?|label?|index?|values?}`、`page.drag{from,to}`、`page.scroll{target?,deltaX?,deltaY?}`。
- 动作前自动滚入视口；`--lazy` 几何按发布快照读，驱动在滚动后刷新布局再取坐标。
- `click` 回执：`{ok,url,title,popups?:[{tabId,label}],dialog?:{type,message,defaultPrompt?}}`；点击打开 alert/confirm/prompt 时带回 `dialog`，用 `page.dialog{tabId,accept,promptText?}` 处理。
- 键名：支持 Playwright 风格组合键（`Control+a`、`Shift+Tab`、`ControlOrMeta+Enter`）。
- 等待：`page.wait{tabId,for:"selector"|"url"|"function"|"load",selector?,url?,expression?,state?:"visible"|"hidden"|"attached",timeout?}` → `{ok,elapsedMs}`；`url` 支持 `*` 通配。
- 页内代码：`page.evaluate{tabId,expression,arg?,timeout?}` → `{value}`；`expression` 为函数/箭头函数时以 `arg` 调用，否则按表达式/语句求值。
- 逃生口：`page.cdp{tabId,method,params}` → `{result}`；调用后该页 ref 全部失效。
- 错误码：`E_ENGINE_DOWN`、`E_NO_TAB`、`E_TARGET_NOT_FOUND`、`E_TARGET_AMBIGUOUS`、`E_STALE_REF`、`E_TIMEOUT`、`E_NAV_FAILED`、`E_NOT_ALLOWED`、`E_NOT_INTERACTABLE`、`E_INTERNAL`。

## 5. 帧与输入（渲染消费端）

- `page.frame{tabId,format?:"jpeg"|"png",quality?,maxWidth?,maxHeight?}` → `{seq,data,mime,width,height,ts}`。
  - 每调用截一帧（约 5–10ms）；`data` 不变时 `seq` 不变，消费端按 `seq` 去重。
  - `maxWidth/maxHeight` 以 clip+scale 降采样生效。
- 输入转发：`input.mouse{tabId,type:"move"|"down"|"up"|"click"|"wheel",x,y,button?,clickCount?,modifiers?,deltaX?,deltaY?}`、`input.key{tabId,type:"down"|"up"|"press"|"text",key?,code?,text?,modifiers?}`；坐标用 CSS 像素（`page.viewport` 口径）。
- 渲染器义务：
  1. `page.viewport` 跟随容器 CSS 尺寸（`ResizeObserver`，dpr=1），尺寸 <2 或不可见时不发。
  2. 容器可见（面板展开、当前标签激活）时按 125ms 拉 `page.frame` 并绘制；不可见暂停拉取。
  3. 按 250ms 拉 `page.state` 同步标题、最终 URL、错误、前进后退状态。
  4. 关闭标签或销毁时调 `tab.close`；导航复用同一 tab 调 `page.navigate`。
  5. 引擎不可用或 `E_ENGINE_DOWN`：显示错误信息（`error.message`），不回退静默，不清空其它载体。
- 共享适配器：`engine/surface.mjs` 的 `createEngineSurface({container,engineCall,surfaceClass?,frameClass?,framePollMs?,statePollMs?,quality?,onState?,onFrame?,onError?})` 返回 `{tabId,engineUrl,visible,lastState,element,image,call,navigate,reload,back,forward,syncViewport,refreshState,setVisible,dispose}`，完整实现以上义务。
- 多渲染接入：Web 侧栏 `src/side-browser.js` 用 `createEngineSurface` + `dsb-engineSurface/dsb-engineFrame` 类；GUI 侧栏（SubPj6）可同样引入或保持自有同形适配器；两边共用同一 `@engine` 卡与命令字段。

## 5.1 AI 操控活动与接管视觉

- `Tab.activity`（可选）：`{seq, ts, kind, x?, y?, label?}`；驱动在 agent 操作（click/hover/fill/select/press/drag/scroll/navigate/back/forward/reload/evaluate/snapshot/screenshot）时递增 `seq` 并记录页内 CSS 像素坐标与 `label`；渲染端自身的 `page.state`/`page.frame` 轮询不记录。
- 渲染端义务：收到新 `seq` 时在视口内画 Agent 光标（`x,y`，无坐标沿用上次位置）与动作气泡（`label || kind`），1.8s 无新动作淡出；期间把该标签页标为 AI 操控中（标签 chip 高亮 + 侧栏面板光环），淡出后恢复。
- 共享适配器：`createEngineSurface` 接收 `onActivity({active, activity})`，内置光标/气泡覆盖层（`cursorClass`/`labelClass` 可定制），经 `setActivity` 触发；Web 侧栏用 `dsb-engineCursor`/`dsb-engineCursorLabel` 与 `dsb-aiActive`/`dsb-tabAi` 样式。

## 6. 验证

- 驱动验收：`bun engine/test/driver-test.mjs <moli端口>`（需先启动 `moli serve --lazy --resource -p <端口>`），覆盖 137 项：导航/DOM/快照与 ref 稳定/子树与视口快照/点击滚入视口/填表/select/contenteditable/组合键/对话框/登录 cookie/截图与视口/推帧 seq 与缩放/前进后退/space/滚轮/活动 activity/错误码。
- 宿主冒烟：`bun engine/test/host-smoke.mjs [网关端口=8124] [token]`（`--live` 额外导航 example.com），验证 `/gateway/cards` 出现 `@engine` 且 card-call 往返正常。
- 引擎冒烟脚本与调研材料：`20261220212507-无头引擎选型与方案/调研材料/`。

## 7. 纯 Web 引擎宿主（无桌面壳）

- 宿主：Floria 内置网关 `src/web/gateway/engineHost.ts`，网关监听成功后自动启动；驱动库在 `src/web/engine/`（由 `SubPj5 tools/sync.ts deploy` 同步，随 CLI exe 打包）。
- 拉起：解析 `<便携根>/.tools/moli/moli.exe`（或 `FLORIA_ENGINE_EXE`），在 `127.0.0.1:9300-9399` 选空闲端口，`moli.exe serve --lazy --resource --screencast-interval-ms 100 --host 127.0.0.1 -p <port> -P <便携根>/.claude/engine/profile`；退出 2s 后重启。
- 登记：以 `ws://127.0.0.1:<网关端口>/ws?token=<网关 token>` 连接本网关，`card-caps` 上报 `{instanceId:"engine-<网关进程pid>", label:"@engine", kind:"engine", ns:"floria-engine-browser", cmds:[…], ready:true}`；收 `card-call` 转 `driver.call`，回 `card-result`（错误回字符串 `<CODE>: <message>`）。
- 生命周期：`stopLocalGateway()` 调 `stopEngineHost()` 关 WS、释放驱动并杀 moli；引擎宿主 WS 打标 `__floriaEngineHost`，不计入 `hasClients()`，无浏览器客户端时网关仍按空闲策略回收。
- 开关：`FLORIA_ENGINE_HOST=0` 禁用宿主；找不到 moli.exe 时静默跳过（Web 侧栏自动回退 iframe）。
- 定位：桌面壳（SubPj6）另起自己的引擎时与网关宿主使用同一卡片协议，`/gateway/call` 按最新登记的持卡连接路由。
