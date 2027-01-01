**强制规则（v1099 候选）** 工作区 comments 已退役，禁止恢复入口、读写或打包。旧件只在授权停写、全备并验证恢复后，按引擎在离线副本显式归档。平权配置尚在设计，禁止直接合并设置、继承授权或凭据、放宽隔离钩子或改动生产配置。 [验收与交接](../.claude/temp/20270101-node-config/handoff.md)

**运行目录强制规则（v1098）**　TS 只用 .claude，Rust 只用 .claw，按同引擎连续节点归组，保留独立 project-id、嵌套与迁回。项目持有转录、历史、file-ache、tasks 和 Rust sessions/<project-id>；全局根持有引擎配置。TS PID、shell 及 worker 现场归 runtime，后台输出归 runtime/logs/tasks，诊断、错误、MCP、网关和站点日志归 runtime/logs。重建缓存归 cache（含 bin 与 insights）；日历读转录。会话截图与粘贴归 file-ache，项目插图归 _assets；禁建 images、preview、neturon 旧入口。禁止按年龄清除历史、计划、快照或临时成果。配置写前备份间隔至少 60 秒、保留最近 5 份，E 盘全备独立。凭据、权限、Moli engine/profile 原位保护。只按白名单携带，真实节点由 Floria 新根会话协调，先授权、停写、全备、验证恢复再在副本演练，旧 1b 不重跑。Pj15 先确认 restricted:true，仅合成，禁读媒体。见[运行存储](../运行存储.md)与[切换交接](../.claude/temp/20270101-storage-layout/handoff.md)。

# Floria TS 引擎

**便携机制与职责（强制）**　每个节点可单独启动。TS 只用 .claude，Rust 只用 .claw，分别持有稳定 project-id。沿同引擎身份或中立容器连续可达的最外有效节点归组，项目本地保留会话、历史、附件与信任边界。改名、换盘、迁回保留 ID。1a 由 Codex 验证机制、并存部署和告知。1b 由 Floria 新全局根会话调度各项目新会话自检、登记和迁移。禁止猜测归属、覆盖原数据、强停在用进程或多版本共写。Pj15 先确认受限模式为 true，严禁访问媒体内容和未经授权改动生产数据。详见[运行存储](../运行存储.md)。

按[本项目指引](CLAUDE.md)隔离构建与验证。从 Git 内子目录启动要验证最近项目存储的信任键，包括旧 projects 和 project-id 两种情况。
