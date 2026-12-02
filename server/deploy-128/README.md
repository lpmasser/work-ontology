# 128 团队网页

| 项目 | 路径或名称 |
| --- | --- |
| 网页 | `https://10.100.30.128:8099` |
| Compose 项目 | `infohub-team` |
| 部署源 | `/opt/infohub-team/release` |
| 持久目录 | `/srv/infohub-team` |

把匹配入口 IP 的 TLS 证书和私钥放在持久目录的 `settings/tls.crt`、
`settings/tls.key`。浏览器需要信任证书。将 128 上生成的 GitLab 部署密钥
放在 `credentials/id_ed25519`，将经核验的 GitLab 主机公钥放在
`credentials/known_hosts`。为部署密钥授予目标项目写权限。只有同步容器挂载该目录。
settings、credentials 和 workspaces 由 UID 1000 访问，目录使用 0700，私钥和 Web
配置使用 0600。前端产物放在 static 目录，更新时先传哈希资源，再原子替换
`index.html`。

从部署源目录执行：

```sh
docker compose -f server/deploy-128/compose.yaml build web
```

按 [WEB-API.md](../WEB-API.md#服务配置与运行)配置每个用户。使用 `web.example.json`
创建 `settings/web.json`，口令哈希和普通用户副本沿用个人部署的方式。
为每位用户创建普通 Git 副本，设置仓库的 `infohub.shared`，并在其
`.git/infohub-sync/config.json` 中启用 `workspaceLock`、配置提交作者显示名：

```sh
docker compose -f server/deploy-128/compose.yaml run --rm --no-deps -T sync sh -euc '
  git init --initial-branch=main /workspaces/alice
  git -C /workspaces/alice remote add origin git@git.uino.com:uino_zhangyitian/infohub.git
  git -C /workspaces/alice config infohub.shared true
  git -C /workspaces/alice config user.name "Alice"
  git -C /workspaces/alice config user.email "sync@infohub.local"
  mkdir -p /workspaces/alice/.git/infohub-sync
  printf "%s\n" "{\"workspaceLock\":true,\"identity\":{\"user\":\"Alice\",\"machine\":\"网页/128\"}}" \
    > /workspaces/alice/.git/infohub-sync/config.json
'
docker compose -f server/deploy-128/compose.yaml up -d --force-recreate
```

删账号时从 `settings/web.json` 的 users 中删除该条目，再用上述 `up` 命令重建。
已签发的网页会话随重启失效。用户副本保留在持久目录。

重装 128 前先停止 Compose，完整备份 `/srv/infohub-team` 到系统盘之外。
保留文件权限、所有者和副本的隐藏目录 `.git`。恢复到原路径后再启动，保留已保存
但尚未发布的编辑及同步状态。

验收用另一套持久目录，通过 `INFOHUB_TEAM_HOME`、`INFOHUB_TEAM_BIND` 及
`docker compose -p` 指定独立目录、端口与 Compose 项目。写入测试使用临时 GitLab 项目。
