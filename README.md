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

Automatic agent setup covers Claude Code, Codex, Pi, OpenCode, agy (Antigravity CLI), DeepSeek Harness, and ZCode when their configuration directories exist. OpenCode reads `AGENTS.md` and `skills/infohub/SKILL.md` under its global configuration directory. This is `~/.config/opencode` by default, `$XDG_CONFIG_HOME/opencode` when set, or the directory selected by `OPENCODE_CONFIG_DIR`. The installer and `brief` refresh the generated instruction block while preserving handwritten text. For another agent, use the `infohub` command and register the shipped Skill through that agent's own mechanism. [OpenCode instructions](https://opencode.ai/docs/instructions/) · [OpenCode skills](https://opencode.ai/docs/skills/)

The installer detects agy through `~/.gemini/antigravity-cli` and uses its shared `~/.gemini/GEMINI.md` and `~/.gemini/config/skills/` paths. [Antigravity configuration discovery](https://antigravity.google/docs/customization-discovery?tab=cli)

`brief`, `get` and `around` resolve projects and objects in their owning workspace. `find` searches every configured workspace, and `check <paths...>` validates each file in its own workspace. Use `--root <directory>` to select a checkout explicitly. `sync` and `overview` use the workspace containing the current directory or the first listed workspace. Use Git from each checkout to commit and push its files.

The installed `infohub brief` first fast-forwards the tool checkout to `origin/main` and refreshes the Skill links after an update. When the tool checkout is dirty, on another branch, unable to fetch or unable to fast-forward, `brief` reports the reason and current revision and continues. It then refreshes each selected content checkout with a 10-second limit per checkout, refreshes the generated instructions, and launches the existing `infohub sync run` detached if no loop is alive. `infohub check` also ensures a loop is running. The PID lease prevents duplicate loops. With an existing loop, brief skips its exclusive opening refresh and leaves synchronization to that loop. Windows launches without a console. Local on-demand loops exit after 10 continuous minutes with a clean workspace and all commits published; this keeps short Agent pauses covered without running throughout an unused login session. Dirty content still follows the existing draft backup and 30-minute idle auto-commit policy. Docker and manual foreground loops keep running.

Desktop preferences, sessions and `.git/infohub-workbench` caches are retained; the content repository is never removed. If an old desktop build cannot handle `--quit`, or a save prompt is cancelled, migration stops before removal and asks you to exit from the application once. See [synchronization and migration](scripts/SERVICES.md) for lifecycle, status and platform limits.

An InfoHub workspace supplies `ontology/ontology.json`, Markdown objects, its rules page and any workspace-owned skills. `core/` owns parsing and queries, `cli/` exposes commands, `sync/` owns synchronization, `server/` supplies validation, draft handling, and the authenticated Web service ([API contract](server/WEB-API.md)), and `hooks/pre-receive` integrates push validation with a Git server.

```sh
infohub brief <project>
infohub find --type work_item
infohub overview
infohub sync status
infohub check
npm test
```

Maintainers: see [AGENTS.md](AGENTS.md). Licensed under [MIT](LICENSE).

Annotations live outside documents, one file per annotation in `.infohub/批注/` of the vault holding the annotated document; `core/annotations.mjs` owns their format, anchoring and validation. `infohub annotations [target]` lists them, `infohub annotate <target> --author <who> [--quote <text>] <content>` writes one and `infohub annotations delete <id>` removes one; both only change the working tree, so the Agent commits them with its document change. Project `brief` lists annotated objects, `get`/`around` show an object's annotations and `check` reminds about them. Overview's blocked work comes from annotations not written on the web (`via: web`). Annotations written on the web are published to `main` at once by the background sync; see [the API contract](server/WEB-API.md).

## CLI plugins

Enable a trusted local JavaScript module by adding its absolute entry path to the optional `plugins` mapping in `~/.config/infohub/config.json`. Use lowercase letters, digits, underscores and hyphens for plugin names. Start each name with a letter or digit. The installer preserves those entries. Each key is also the plugin's property namespace.

```json
{
  "plugins": {
    "example": "/absolute/path/to/example/plugin.mjs"
  }
}
```

The module default-exports an object with any of these three hooks. Each hook receives the host API as its second argument.

- `commands` maps a command name to `{ help?, run(context, api) }`. An optional `help` starts with a space and supplies the argument synopsis and description after the name. `run({ args, repositories, local }, api)` can be async and returns an exit code. `repositories` lists the selected repositories and `local` is the current or default entry. Each entry exposes `root` and the optional `personal` flag. Names must be unique across plugins and built-ins.
- `onBriefOrCheck({ repositories }, api)` can be async. `brief` calls it once after refresh and project resolution. `check` calls it once after starting synchronization for the selected repositories. The hook receives the entire configured repository list, even when the command selects a single repository.
- `validateProperties({ path, type, properties }, api)` returns an array of diagnostic messages. Local `check` calls it for each selected object's structurally valid namespace matching the plugin name. An explicit model file checks every object in that repository. Issues appear with the file path and affect the exit code.

The host API exposes the following values for plugins.

| API | Contract |
| --- | --- |
| `runtime` | Absolute `node` and `cli` paths to invoke this InfoHub installation. |
| `repositories` | All locally configured repositories as read-only `{ root }` entries. `--root` scopes the command's selected repositories. |
| `dataDir` | The plugin's machine-local data directory at `~/.config/infohub/plugins/<name>/`. The plugin creates it when it needs to store data. |
| `findExecutable(name)` | Resolve an executable from the original CLI PATH, or return `undefined`. |
| `loadObjects(root)` | Promise of indexed objects with `id`, `type`, `title`, vault-relative `path`, and `frontmatter`. |
| `isActiveWork(object)` | True for an unfinished, unarchived work item. |
| `isProcessAlive(pid)` | Whether a PID is alive. |
| `lease(file, { ifBusy: true })` | Promise of an async release function, or `null` when another process holds the lease. |
| `readJson(file, fallback)` | Promise of parsed JSON, or the supplied value for a missing file. |
| `writeJson(file, value)` | Promise that resolves after atomically replacing the JSON file. |

Object frontmatter accepts optional `plugins` on any object class. It is a mapping of nonempty plugin names to property mappings. Namespace values and nested data survive without the corresponding plugin. Pre-push, server validation, and synchronization preflight validate the structure and the usual model rules independently of local plugin configuration.
