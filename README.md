# work-ontology

A local-first ontology CLI and Git synchronization toolkit for InfoHub workspaces. Query Markdown objects, follow their relations, validate changes, and keep shared workspaces synchronized. The software is public; your workspace content and Git repository remain yours.

Requires Node.js 24.11 or later and Git 2.38 or later on macOS, Windows or Linux.

```sh
git clone https://github.com/lpmasser/work-ontology.git
cd work-ontology
npm ci
node scripts/install.mjs --config <config.json>
```

The configuration lists each content repository. Use the same format in `~/.config/infohub/config.json`, where the installer also saves the runtime paths. A later installation can read that file directly.

```json
{
  "repositories": [
    {
      "root": "/absolute/path/to/your/checkout",
      "repository": "ssh://git@example.org/team/infohub.git",
      "webUrl": "https://infohub.example.org"
    }
  ]
}
```

Use absolute checkout paths. The optional `webUrl` is the browser base address for object links. At most one entry may specify `"personal": true`. Each workspace supplies its own model at `ontology/ontology.json` and declares a vault-relative Markdown `rulesPath` in the model. The rules page contains `改文档前通读` and, for models with capabilities, `写能力页前的自查`.

The installer clones or reuses each checkout, sets up the global command and InfoHub Skill, and generates instructions from [InfoHub 使用与接入](docs/InfoHub使用与接入.md). When a personal workspace is configured, its `AI开发工程化/个人做事与协作原则.md` supplies a `常驻指令` section and its `skills/` supplies additional Skills. The installer also retires that workspace's old desktop app and native sync registration if present. Each non-personal checkout gets the pre-push check for commits sent to `main` and uses draft branches and idle publishing without the server draft rollup.

`brief`, `get` and `around` resolve projects and objects in their owning workspace. `find` searches every configured workspace, and `check <paths...>` validates each file in its own workspace. Use `--root <directory>` to select a checkout explicitly. `sync` and `overview` use the workspace containing the current directory or the first listed workspace. Use Git from each checkout to commit and push its files.

A work item may carry `owner_thread`, the full `codex://threads/<UUID>` link of the session responsible for it; `infohub check` and push validation accept the field only on work items with a complete link. It records who is responsible; sessions follow each other through their own codexhost watches. In the personal workspace, when a codexhost CLI is available (`CODEXHOST_CLI_PATH`, else `codexhost` on `PATH`), `infohub brief` and `infohub check` also start an on-demand work summary: the current owner of each unfinished work item is subscribed by default and is told once when the owner is first set or changes; after that each owner session gets at most one summary every 15 minutes covering all its works, sent only when something needs it — a delegated session running with nobody watching it, or one that stopped unfinished. `infohub unsubscribe <work ID>` opts the current owner out (a new owner is subscribed again); `infohub subscribe <work ID>` restores it.

The installed `infohub brief` first fast-forwards the tool checkout to `origin/main` and refreshes the Skill links after an update. When the tool checkout is dirty, on another branch, unable to fetch or unable to fast-forward, `brief` reports the reason and current revision and continues. It then refreshes each selected content checkout with a 10-second limit per checkout, refreshes the generated instructions, and launches the existing `infohub sync run` detached if no loop is alive. `infohub check` also ensures a loop is running. The PID lease prevents duplicate loops. With an existing loop, brief skips its exclusive opening refresh and leaves synchronization to that loop. Windows launches without a console. Local on-demand loops exit after 10 continuous minutes with a clean workspace and all commits published; this keeps short Agent pauses covered without running throughout an unused login session. Dirty content still follows the existing draft backup and 30-minute idle auto-commit policy. Docker and manual foreground loops keep running.

Desktop preferences, sessions and `.git/infohub-workbench` caches are retained; the content repository is never removed. If an old desktop build cannot handle `--quit`, or a save prompt is cancelled, migration stops before removal and asks you to exit from the application once. See [synchronization and migration](scripts/SERVICES.md) for lifecycle, status and platform limits.

An InfoHub workspace supplies `ontology/ontology.json`, Markdown objects, its rules page and any workspace-owned skills. `core/` owns parsing and queries, `cli/` exposes commands, `sync/` owns synchronization, `server/` supplies validation, draft handling, and the authenticated Web service ([API contract](server/WEB-API.md)), and `hooks/pre-receive` integrates push validation with a Git server.

```sh
infohub brief <project>
infohub find --type work_item
infohub overview
infohub unsubscribe <work ID>
infohub sync status
infohub check
npm test
```

Maintainers: see [AGENTS.md](AGENTS.md). Licensed under [MIT](LICENSE).

Annotations live outside documents, one file per annotation in `.infohub/批注/` of the vault holding the annotated document; `core/annotations.mjs` owns their format, anchoring and validation. `infohub annotations [target]` lists them, `infohub annotate <target> --author <who> [--quote <text>] <content>` writes one and `infohub annotations delete <id>` removes one; both only change the working tree, so the Agent commits them with its document change. Project `brief` lists annotated objects, `get`/`around` show an object's annotations and `check` reminds about them. Overview's blocked work comes from annotations not written on the web (`via: web`). Annotations written on the web are published to `main` at once by the background sync; see [the API contract](server/WEB-API.md).
