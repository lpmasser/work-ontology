# 128 团队网页

| 项目 | 路径或名称 |
| --- | --- |
| 网页 | `http://10.100.30.128:8099` |
| Compose 项目 | `infohub-team` |
| 部署源 | `/opt/infohub-team/release` |
| 持久目录 | `/srv/infohub-team` |

将 128 上生成的 GitLab 部署密钥
放在 `credentials/id_ed25519`，将经核验的 GitLab 主机公钥放在
`credentials/known_hosts`。为部署密钥授予目标项目写权限。只有同步容器挂载该目录。
settings、credentials 和 workspaces 由 UID 1000 访问，目录使用 0700，私钥和 Web
配置使用 0600。前端产物放在 static 目录，更新时先传哈希资源，再原子替换
`index.html`。

从部署源目录执行：

```sh
docker compose -f server/deploy-128/compose.yaml build web
```

首次部署时将 `web.example.json` 复制为持久目录下的 `settings/web.json`，
配置文件归 UID 1000 所有，权限为 0600。通过以下命令开通和删除账号：

```sh
./server/deploy-128/account.sh add-user alice "Alice"
./server/deploy-128/account.sh remove-user alice
```

添加命令只在终端打印一次初始口令，通过私密渠道交给账号本人。两条命令都会重建服务，
现有会话需要重新登录。删除账号保留其副本；服务至少需要一个账号，删除最后一个前先添加接替账号。

重装 128 前先停止 Compose，完整备份 `/srv/infohub-team` 到系统盘之外。
保留文件权限、所有者和副本的隐藏目录 `.git`。恢复到原路径后再启动，保留已保存
但尚未发布的编辑及同步状态。

验收用另一套持久目录，通过 `INFOHUB_TEAM_HOME`、`INFOHUB_TEAM_BIND` 及
`docker compose -p` 指定独立目录、端口与 Compose 项目。写入测试使用临时 GitLab 项目。
