**强制规则（v1099 候选）** 工作区 comments 已退役，禁止恢复入口、读写或打包。旧件只在授权停写、全备并验证恢复后，按引擎在离线副本显式归档。平权配置尚在设计，禁止直接合并设置、继承授权或凭据、放宽隔离钩子或改动生产配置。 [验收与交接](../.claude/temp/20270101-node-config/handoff.md)
**文件权限** 文件工具只注册一次，定义参数、权限、执行与结构化结果。编辑器与 Agent 经适配器调用同一工具，身份由可信运行时绑定。独立配对用户在授权项目内可直接保存、新建、导入，无需模型与逐次审批。Agent 按引擎审批 Edit、Write。普通令牌不能写或批准。禁止通用工具 HTTP 入口、身份自报、脚本、卡片、代理或配置绕过。拒绝私密文件、跨节点及无基线覆盖，审批前取版本，提交前复核，备份失败不写，原子发布并记录真实变更的项目、主体、相对路径、事务和前后哈希。本会话恢复须经 Write 审批并复核原件和版本字节。断线撤销旧审批。原生 Shell/LPAC 兼容与 MCP 隔离单列待办，未并入本次文件工具交付；保留既有合法 Shell 行为，禁止借拆分恢复裸写、放宽文件审批或信任 MCP 只读声明。会话图只入所属引擎 file-ache，项目插图入 _assets。见[文件工具接力](../.claude/temp/20270102095151-tool-gateway/handoff.md)。

**运行目录强制规则（v1098）**　TS 只用 .claude，Rust 只用 .claw，按同引擎连续节点归组，保留独立 project-id、嵌套与迁回。项目持有转录、历史、file-ache、tasks 和 Rust sessions/<project-id>；全局根持有引擎配置。TS PID、shell 及 worker 现场归 runtime，后台输出归 runtime/logs/tasks，诊断、错误、MCP、网关和站点日志归 runtime/logs。重建缓存归 cache（含 bin 与 insights）；日历读转录。会话截图与粘贴归 file-ache，项目插图归 _assets；禁建 images、preview、neturon 旧入口。禁止按年龄清除历史、计划、快照或临时成果。配置写前备份间隔至少 60 秒、保留最近 5 份，E 盘全备独立。凭据、权限、Moli engine/profile 原位保护。只按白名单携带，真实节点由 Floria 新根会话协调，先授权、停写、全备、验证恢复再在副本演练，旧 1b 不重跑。Pj15 先确认 restricted:true，仅合成，禁读媒体。见[运行存储](../运行存储.md)与[切换交接](../.claude/temp/20270101-storage-layout/handoff.md)。

# Floria TS 引擎
**发布准则** TS 8124 与 Rust 18199 独立版本、更新日志、验收回执和 Release。使用当前获批前端及同一网关构建单文件，核对内嵌哈希。分别通过真实桌面与 Chrome、审批、历史、断线和图像回归后才可切换。先查活跃会话、备份并验证恢复，正常关闭，逐端复核健康、版本、哈希和文件操作。仅推对应 origin，禁止推 Rust upstream。 见[发布验收](../.claude/projects/memory/project_dual_release.md)。

**便携机制与职责（强制）**　每个节点可单独启动。TS 只用 .claude，Rust 只用 .claw，分别持有稳定 project-id。沿同引擎身份或中立容器连续可达的最外有效节点归组，项目本地保留会话、历史、附件与信任边界。改名、换盘、迁回保留 ID。1a 由 Codex 验证机制、并存部署和告知。1b 由 Floria 新全局根会话调度各项目新会话自检、登记和迁移。禁止猜测归属、覆盖原数据、强停在用进程或多版本共写。Pj15 先确认受限模式为 true，严禁访问媒体内容和未经授权改动生产数据。详见[运行存储](../运行存储.md)。

按[本项目指引](CLAUDE.md)隔离构建与验证。从 Git 内子目录启动要验证最近项目存储的信任键，包括旧 projects 和 project-id 两种情况。
