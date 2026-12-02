# work-ontology

A local-first ontology CLI and Git synchronization toolkit for InfoHub workspaces. Query Markdown objects, follow their relations, validate changes, and keep shared workspaces synchronized. The software is public; your workspace content and Git repository remain yours.

Requires Node.js 24.11 or later and Git 2.38 or later on macOS, Windows or Linux.

```sh
git clone https://github.com/lpmasser/work-ontology.git
cd work-ontology
npm ci
node scripts/install.mjs --infohub-url <your-workspace-git-url> --root <workspace-directory>
```

The initial installation asks for no hard-coded server: supply your own InfoHub Git address with `--infohub-url`. It is saved with the workspace location and runtime paths in `~/.config/infohub/config.json`. Subsequent runs read that configuration. Configure Git authentication separately; do not put passwords or tokens in repository URLs.

The installer sets up the `infohub` command and agent instructions/skills, safely retires installed InfoHub Workbench/Otterly applications and their login entries, and removes this clone's old native synchronization registration. It does not register or start any service. Use the browser frontend to read and edit; agents continue using their local clone.

For a team workspace, add `--team`. This installs the basic Skill, installs a pre-push hook in the shared clone, and uses the resident instructions from `ontology/InfoHub使用入口.md`. The hook validates the commit sent to `main` using the same rules as server validation. `brief` updates generated instructions from the published shared `main`. Shared clones use draft branches and idle publishing without a server conflict rollup or CodexHost work summaries.

Add `--personal-root <existing-clone>` to use a personal workspace alongside the shared workspace. Use `--personal-web-url` for the personal workspace. Personal instructions come from `AI开发工程化/个人常驻指令补充.md`. Each workspace resolves its own relationships. `find` searches both, and `check <paths...>` validates each file in its workspace. `sync` uses the workspace containing the current directory, or the shared workspace if run elsewhere. Use `--root` to select a workspace explicitly.

Enable `--model-publisher` on the one machine responsible for the personal model copy. On this machine, `brief` validates the personal tree against the model from published shared `main` before updating and committing the generated JSON. If the model requires changes to personal documents, stage those changes and run `infohub model publish` to validate and commit them together. In a dual-workspace installation, `check` verifies the personal copy against the published shared model. A standalone personal workspace, including the Web server, reads its committed model copy locally.

A work item may carry `owner_thread`, the full `codex://threads/<UUID>` link of the session responsible for it; `infohub check` and push validation accept the field only on work items with a complete link. It records who is responsible; sessions follow each other through their own codexhost watches. When a codexhost CLI is available (`CODEXHOST_CLI_PATH`, else `codexhost` on `PATH`), `infohub brief` and `infohub check` also start an on-demand work summary: the current owner of each unfinished work item is subscribed by default and is told once when the owner is first set or changes; after that each owner session gets at most one summary every 15 minutes covering all its works, sent only when something needs it — a delegated session running with nobody watching it, or one that stopped unfinished. `infohub unsubscribe <work ID>` opts the current owner out (a new owner is subscribed again); `infohub subscribe <work ID>` restores it.

`infohub brief` first attempts a safe fetch/fast-forward within 10 seconds, explains offline or unsafe skips, then launches the existing `infohub sync run` detached if no loop is alive. `infohub check` also ensures a loop is running. The PID lease prevents duplicate loops. With an existing loop, brief skips its exclusive opening refresh and leaves synchronization to that loop. Windows launches without a console. Local on-demand loops exit after 10 continuous minutes with a clean workspace and all commits published; this keeps short Agent pauses covered without running throughout an unused login session. Dirty content still follows the existing draft backup and 30-minute idle auto-commit policy. Docker and manual foreground loops keep running.

Desktop preferences, sessions and `.git/infohub-workbench` caches are retained; the content repository is never removed. If an old desktop build cannot handle `--quit`, or a save prompt is cancelled, migration stops before removal and asks you to exit from the application once. See [synchronization and migration](scripts/SERVICES.md) for lifecycle, status and platform limits.

An InfoHub workspace supplies `ontology/ontology.json`, Markdown objects, its agent instructions, and any workspace-owned skills. `core/` owns parsing and queries, `cli/` exposes commands, `sync/` owns synchronization, `server/` supplies validation, draft handling, and the authenticated Web service ([API contract](server/WEB-API.md)), and `hooks/pre-receive` integrates push validation with a Git server.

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

Use `node scripts/install.mjs --web-url https://your-infohub.example` to save the browser address. The installer retains it on later runs. Object listings include `/o/<ontology_id>` links when configured; JSON objects also have `url`.

Annotations live outside documents, one file per annotation in `.infohub/批注/` of the vault holding the annotated document; `core/annotations.mjs` owns their format, anchoring and validation. `infohub annotations [target]` lists them, `infohub annotate <target> --author <who> [--quote <text>] <content>` writes one and `infohub annotations delete <id>` removes one; both only change the working tree, so the Agent commits them with its document change. Project `brief` lists annotated objects, `get`/`around` show an object's annotations and `check` reminds about them. Overview's blocked work comes from annotations not written on the web (`via: web`). Annotations written on the web are published to `main` at once by the background sync; see [the API contract](server/WEB-API.md).
