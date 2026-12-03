# 128 团队网页

网页入口为 `http://10.100.30.128:8099`，Compose 项目为 `infohub-team`。
部署源在 `/opt/infohub-team/release`，持久目录为 `/srv/infohub-team`。

以 [web.example.json](web.example.json) 配置持久目录中的 `settings/web.json`。
GitLab 机密应用回调为 `http://10.100.30.128:8099/api/auth/callback`，范围为
`read_api`。将 `{"clientId":"…","clientSecret":"…"}` 写入持久目录的
`credentials/gitlab-oauth.json`。继续用 `credentials/id_ed25519` 推送，SSH
主机键在 `credentials/known_hosts`。秘密文件权限为 0600，容器以 UID 1000 运行。
创建 `workspaces` 和 `sessions`，归 UID 1000 所有，权限为 0700。按
[WEB-API.md](../WEB-API.md#前端构建产物部署)更新 `static` 中的前端产物。

升级时先确认旧副本工作区干净、HEAD 已推送且批注队列清空。停止旧容器后将
`workspaces/eloy` 改名为该用户实际 GitLab 用户名；持有该用户名的成员首次登录时，
服务登记平台账号、保留原副本并启动配套同步。部署和清会话在部署源目录执行：

```sh
docker compose -f server/deploy-128/compose.yaml up -d --build
docker compose -f server/deploy-128/compose.yaml exec -T web node server/revoke-web-sessions.mjs <GitLab用户名>
```

移除项目成员后清掉其网页会话。重装 OntoPlato 栈时保留 `infohub-team` 和
`/srv/infohub-team`。重装 128 系统前先停 Compose，将该目录备份到系统盘之外，
保留权限、所有者、会话文件和副本内的 `.git`；恢复到原路径后再启动。
