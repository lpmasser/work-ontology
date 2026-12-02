---
name: infohub
description: "查询 InfoHub 本体：开工时取项目开工说明（适用规范、工作方法及何时使用、进行中的工作、待你拍板的需求、需关注），按类型/项目/属性/文本查找对象，沿关系 Search Around，校验改过的文档。需要查 InfoHub 时用它，代替 grep。"
---

# InfoHub 命令行

三个平台统一执行 `infohub <命令>`。接入步骤见工具库的《InfoHub 使用与接入》。用户配置 `~/.config/infohub/config.json` 的 `repositories` 列出内容库。Windows 使用 USERPROFILE，macOS/Linux 使用 HOME。可用 `--root <目录>` 明确选一个库。

| 命令 | 用途 |
| --- | --- |
| `brief <项目ID或名称>` | 开工说明。安装版先把工具快进到 origin/main，再刷新内容库并按需启动同步；按输出里的本库规则、工作方法和规范办事 |
| `find [文本] [--type 类] [--project 项目] [--where 字段=值]...` | 查找对象，条件取交集 |
| `around <ID或路径>... [--relation 关系] [--direction outgoing\|incoming] [--include-archived]` | 沿关系找相邻对象（默认不含 `archive/` 下的需求和工作） |
| `get <ID或路径>` | 对象路径、全部属性和它的批注；配置了 webUrl 时附网页链接，正文直接读文件 |
| `annotations [项目\|ID\|路径]` | 列出批注（先拉一次远端）：所指原文或“原文已找不到”、作者、内容 |
| `annotate <ID或路径> --author <作者> [--quote <原文>] <内容>` | 给别人的文档留批注（不写进正文）；只改工作区，随这次改动提交 |
| `annotations delete <批注ID>` | 处理完删批注；只改工作区，和修正文档的改动同一次提交 |
| `sync status` | 后台运行情况、最近拉取/草稿/推送、跳过原因和服务器草稿待处理项（JSON） |
| `sync run [--fetch-seconds N] [--draft-seconds N] [--idle-seconds N]` | 在前台持续运行唯一同步循环；本机由 brief/check 脱离终端按需拉起，干净且提交已发布后闲置 10 分钟退出，服务器仍由 Docker 持续托管。首次已有未提交内容须确认后加 `--include-existing` |
| `sync logs` | 查看日志入口（按需日志在 `.git/infohub-sync/sync.log`）；生命周期与迁移说明见 scripts/SERVICES.md |
| `check [路径...]` | 确保按需循环运行并校验；改完文档后对改过的文件运行，有问题退出码 1；文件上还有批注时列出提醒；按本库规则页附自查提示，能力页另列相邻能力 |

不知道项目 ID 时运行 `brief` 加任意名称，报错会列出全部项目。

`brief`、`get` 和 `around` 分库定位项目与对象，`find` 查询各库，`check <路径...>` 按文件所在库校验。在每个文件所属的库提交和推送。`sync` 使用当前目录所在的库，在库外使用配置的第一项。
