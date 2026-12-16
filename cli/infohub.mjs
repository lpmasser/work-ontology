#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { realpathSync } from 'node:fs';
import { realpath, readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { configureRuntime, readConfig } from '../core/runtime.mjs';
import { loadVault, MODEL_PATH } from '../core/vault.mjs';
import { buildOverview } from '../core/overview.mjs';
import { isArchivedPath, isUnfinishedWork, needsUserDecision, searchAround } from '../core/engine.js';
import { resolveProject, resolveObjectId, filterObjects, objectVault, queryFindVaults, queryGet, queryAroundVaults, documentAnnotations } from '../core/query.mjs';
import { checkPaths, selectIssues } from '../core/validation.mjs';
import { annotationSummary, annotationPath, newAnnotationId, serializeAnnotation, selectionContext, displayText, documentObjectId } from '../core/annotations.mjs';
import { withObjectUrl, objectLocation } from '../core/links.mjs';
import { repositoryConfig, repositoryForPath, resolveRepositories } from '../core/repositories.mjs';
import { command as syncCommand, concerns } from '../sync/command.mjs';
import { ensureOnDemand } from '../sync/on-demand.mjs';
import { writeResident } from '../core/resident.mjs';
import { updateTool } from './update.mjs';
import { loadPlugins, onBriefOrCheck, pluginApis, propertyIssues } from './plugins.mjs';

const toolRoot = path.resolve(import.meta.dirname, '..');

const BUILTIN_HELP = {
  brief: ' <项目>                                              获取项目开工说明（项目 ID 或 title）',
  find: ' [文本] [--type <类>] [--project <项目>] [--where <k=v>]... 查找对象',
  overview: '                                                 需求总览（JSON，同一次文档库快照）',
  around: ' <ID或路径>... [--relation <关系>] [--direction outgoing|incoming] [--include-archived] 查询关联对象（默认不含 archive/ 下的需求和工作）',
  get: ' <ID或路径>                                             获取对象路径、全部属性和它的批注',
  annotations: ' [项目|ID|路径]                                 列出批注（先拉一次远端）；不给参数列出全部\n  annotations delete <批注ID>                                删除一条批注（只改工作区，随修正一起提交）',
  annotate: ' <ID或路径> --author <作者> [--quote <原文>] <内容>  写一条批注（只改工作区，随修正一起提交）',
  check: ' [路径...]                                           校验对象与模型（有错误退出码 1；附本库文档自查提示）',
  sync: ' run|status|logs                               前台同步或查看状态（brief/check 按需启动；服务器由 Docker 托管）',
  help: '                                                     显示帮助信息',
};
const BUILTIN_COMMANDS = new Set(Object.keys(BUILTIN_HELP));

function usage(commands) {
  const builtin = Object.entries(BUILTIN_HELP).map(([name, help]) => `  ${name}${help}`);
  const extensions = [...commands].filter(([, command]) => command.help)
    .map(([name, command]) => `  ${name}${command.help}`);
  return `用法: infohub <命令> [参数...]

命令:
${[...builtin, ...extensions].join('\n')}

选项:
  --root <目录>                                             指定 InfoHub 根目录（覆盖配置文件）
  find/get/around --json                                    输出带 version 的查询 JSON
  find --where-not <k=v> [--has <字段>]                     排除匹配值；要求字段非空，可重复
`;
}

function parseCliArgs(argv) {
  let root = null;
  const filtered = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') {
      if (i + 1 >= argv.length) {
        throw new Error('--root 参数缺少目录路径');
      }
      root = argv[++i];
    } else {
      filtered.push(argv[i]);
    }
  }
  return { root, args: filtered };
}

async function handleBrief({ vault, root, webUrl }, project) {
  const projectId = project.id;

  // 属于该项目的对象集合
  const projectMemberIds = new Set();
  for (const obj of vault.index.objects.values()) {
    if (obj.frontmatter.project_id === projectId) {
      projectMemberIds.add(obj.id);
    }
  }

  const location = object => objectLocation(withObjectUrl(object, webUrl));
  const output = [];
  output.push(`项目入口: ${location(project)}`);
  if (vault.model.rulesPath) output.push(`本库规则: ${path.join(root, vault.model.rulesPath)}`);

  // 规范与方法的相关规则：project_id 是该项目，或 applies_to 包含该项目或属于该项目的对象
  const relatedOfType = type => [...vault.index.objects.values()].filter(obj => obj.type === type && !isArchivedPath(obj.path)
    && (obj.frontmatter.project_id === projectId
      || (obj.frontmatter.applies_to ?? []).some(id => id === projectId || projectMemberIds.has(id))));

  // 规范与方法都按"何时读"列出，Agent 只读这次用得上的；use_when 缺失时提示补写
  const pushWithUseWhen = (heading, objects) => {
    output.push(`\n${heading}:`);
    if (!objects.length) {
      output.push('无');
      return;
    }
    for (const obj of objects) {
      output.push(`${obj.title} — ${obj.frontmatter.use_when || '未写何时使用'} — ${location(obj)}`);
    }
  };
  pushWithUseWhen('适用规范', relatedOfType('standard'));
  pushWithUseWhen('工作方法', relatedOfType('method'));

  const workItems = filterObjects(vault, { projectId }).filter(isUnfinishedWork);

  output.push('\n进行中的工作:');
  if (workItems.length) {
    for (const w of workItems) {
      output.push(`${w.title} [${w.frontmatter.progress}] — ${location(w)}`);
    }
  } else {
    output.push('无');
  }

  const waitingRequirements = filterObjects(vault, { projectId }).filter(needsUserDecision);

  output.push('\n待你拍板的需求:');
  if (waitingRequirements.length) {
    for (const r of waitingRequirements) {
      output.push(`${r.title} [${r.frontmatter.status}] — ${location(r)}`);
    }
  } else {
    output.push('无');
  }

  const byPath = new Map();
  for (const annotation of vault.index.annotations) {
    if (!byPath.has(annotation.docPath)) byPath.set(annotation.docPath, []);
    byPath.get(annotation.docPath).push(annotation);
  }
  const annotatedObjects = [...vault.index.objects.values()].filter(obj =>
    (obj.frontmatter.project_id === projectId || obj.id === projectId) && byPath.has(obj.path));

  output.push('\n需关注:');
  const syncConcerns = await concerns(root);
  if (annotatedObjects.length || syncConcerns.length) {
    output.push(...syncConcerns);
    for (const object of annotatedObjects) {
      const annotations = byPath.get(object.path);
      output.push(`${object.title}：${annotations.length} 条批注；${annotationSummary(annotations[0].content)} — ${location(object)}`);
    }
  } else {
    output.push('无');
  }

  console.log(output.join('\n'));
}

function handleFind(vaults, findArgs) {
  const { json, snapshot } = queryFindVaults(vaults, findArgs);
  if (json) {
    console.log(JSON.stringify(snapshot));
    return;
  }
  for (const obj of snapshot.objects) {
    console.log(`${obj.id}  ${obj.type}  ${obj.title} — ${objectLocation(obj)}`);
  }
  console.log(`共 ${snapshot.objects.length} 个对象`);
}

function handleOverview(vault, config) {
  console.log(JSON.stringify(buildOverview(vault.index, { model: vault.model, webUrl: config?.webUrl })));
}

const ANCHOR_TEXT = {
  anchored: a => `「${a.quote}」`,
  whole: () => '整篇',
  ambiguous: a => `「${a.quote}」（原文出现多处，分不出是哪一处）`,
  missing: a => `「${a.quote}」（原文已找不到）`,
  'no-target': a => `所指文档已不存在：${a.target}`,
};
function annotationLines(annotation, indent = '') {
  const time = new Date(annotation.created).toLocaleString('zh-CN', { hour12: false });
  return [
    `${indent}${annotation.id}  ${annotation.author}${annotation.via === 'web' ? '（网页）' : ''}  ${time}  ${ANCHOR_TEXT[annotation.state](annotation)}`,
    ...annotation.content.split('\n').map(line => `${indent}    ${line}`),
  ];
}

function handleAround(vaults, aroundArgs) {
  const res = queryAroundVaults(vaults, aroundArgs);
  if (aroundArgs.includes('--json')) { console.log(JSON.stringify(res)); return; }

  if (res.annotations.length) {
    console.log(`起点上的批注 (${res.annotations.length})`);
    for (const annotation of res.annotations) console.log(annotationLines(annotation, '  ').join('\n'));
  }
  const matchedGroups = res.groups.filter(g => g.total > 0);
  if (matchedGroups.length === 0) {
    console.log('暂无关联对象');
    return;
  }

  for (const group of matchedGroups) {
    console.log(`${group.label} (${group.total})`);
    for (const obj of group.objects) {
      console.log(`  ${obj.id}  ${obj.title} — ${objectLocation(obj)}`);
    }
  }
}

async function handleGet(vault, target, json, config) {
  const snapshot = queryGet(vault, target, config);
  if (json) { console.log(JSON.stringify(snapshot)); return; }
  const obj = snapshot.object;
  console.log(`路径: ${obj.path}`);
  if (obj.url) console.log(`网页: ${obj.url}`);
  for (const [key, val] of Object.entries(obj.frontmatter)) {
    const displayVal = Array.isArray(val) ? val.join(', ') : val && typeof val === 'object' ? JSON.stringify(val) : val;
    console.log(`${key}: ${displayVal}`);
  }
  if (snapshot.annotations.length) {
    console.log(`批注 (${snapshot.annotations.length}):`);
    for (const annotation of snapshot.annotations) console.log(annotationLines(annotation, '  ').join('\n'));
  }
}

const CURRENT_TYPES = new Set(['project', 'capability', 'standard', 'method', 'requirement']);

function printCheckHints({ vault, root }, targets, full) {
  const notes = vault.notes.filter(note => CURRENT_TYPES.has(note.frontmatter.ontology_type)
    && (full || targets.includes(note.path)));
  if (!notes.length) return;
  if (!vault.model.rulesPath) throw new Error(`${root} 的 ontology.json 缺少 rulesPath`);
  const reference = path.join(root, vault.model.rulesPath);
  console.log(`\n文档自查提示：${reference}#改文档前通读`);
  if (!notes.some(note => note.frontmatter.ontology_type === 'capability')) return;
  console.log(`能力页自查提示：${reference}#写能力页前的自查`);
  if (full) return;

  const capabilities = [...vault.index.objects.values()]
    .filter(obj => obj.type === 'capability' && targets.includes(obj.path));
  const dependsOn = vault.model.relations.depends_on;
  const hasDependsOn = Boolean(dependsOn && (dependsOn.sourceTypes.includes('capability') || dependsOn.targetTypes.includes('capability')));
  for (const cap of capabilities) {
    console.log('');
    console.log(`${cap.title} — ${cap.path}`);
    const groups = hasDependsOn
      ? searchAround(vault.index, vault.model, { ids: [cap.id], relation: 'depends_on', direction: 'both' }).groups.filter(g => g.total > 0)
      : [];
    if (!groups.length) {
      console.log('  相邻能力页：无');
      continue;
    }
    for (const group of groups) {
      console.log(`  ${group.label}：`);
      for (const obj of group.objects) {
        console.log(`    ${obj.title} — ${obj.path}`);
      }
    }
  }
}

async function handleCheck({ vault, root }, paths, plugins, apis) {
  const targets = await checkPaths(root, paths, vault.model);
  const issues = paths.length ? selectIssues(vault.index.issues, targets) : [...vault.index.issues];
  if (plugins.size) {
    const objects = [...vault.index.objects.values()]
      .filter(object => !paths.length || targets.includes(MODEL_PATH) || targets.includes(object.path));
    issues.push(...propertyIssues(plugins, objects, apis));
  }

  if (issues.length === 0) {
    console.log('无问题');
  } else {
    for (const issue of issues) {
      console.log(`${issue.path}：${issue.message}`);
    }
    console.log(`共 ${issues.length} 个问题`);
  }

  // Annotations are reminders for the owner, never failures.
  const reminders = vault.index.annotations.filter(annotation => paths.length ? targets.includes(annotation.docPath) : annotation.state === 'no-target');
  if (reminders.length) {
    console.log(`\n提醒：还有 ${reminders.length} 条批注待处理（处理完用 infohub annotations delete <批注ID> 删除）`);
    for (const annotation of reminders) console.log([`  ${annotation.docPath ?? annotation.file}`, ...annotationLines(annotation, '    ')].join('\n'));
  }
  printCheckHints({ vault, root }, targets, !paths.length);
  return issues.length === 0 ? 0 : 1;
}

async function startSync(root, refresh) {
  const { reason } = await ensureOnDemand(root, { refresh });
  if (reason) console.error(`InfoHub 同步：${reason}`);
}

// A document is either an ontology object (by ID or path) or a file inside one of the vaults.
async function resolveDocument(vaults, target) {
  const entry = objectVault(vaults, target);
  if (entry) {
    const object = entry.vault.index.objects.get(resolveObjectId(entry.vault.index, target));
    return { entry, docPath: object.path, target: object.id };
  }
  const absolute = await realpath(target).catch(() => null);
  const owner = absolute && repositoryForPath(vaults, absolute);
  if (!owner) throw new Error(`找不到对象或库内文件: ${target}`);
  const docPath = path.relative(owner.root, absolute).split(path.sep).join('/');
  return { entry: owner, docPath, target: documentObjectId(await readFile(absolute, 'utf8')) ?? docPath };
}

async function handleAnnotations(vaults, params) {
  const [target, ...rest] = params;
  if (rest.length) throw new Error('annotations 只接受一个项目、ID 或路径');
  let rows = vaults.flatMap(entry => entry.vault.index.annotations.map(annotation => ({ entry, annotation })));
  const hasProject = target && vaults.some(({ vault }) => [...vault.index.objects.values()]
    .some(o => o.type === 'project' && (o.id === target || o.title === target)));
  if (hasProject) {
    const project = resolveProject(vaults, target);
    rows = rows.filter(({ entry, annotation }) => entry.vault.index.objects.get(project.id) === project
      && [...entry.vault.index.objects.values()].some(object => object.path === annotation.docPath
        && (object.id === project.id || object.frontmatter.project_id === project.id)));
  } else if (target) {
    const { entry, docPath } = await resolveDocument(vaults, target);
    rows = documentAnnotations(entry.vault.index, docPath).map(annotation => ({ entry, annotation }));
  }
  if (!rows.length) { console.log('没有批注'); return; }
  for (const { entry, annotation } of rows) {
    const object = [...entry.vault.index.objects.values()].find(o => o.path === annotation.docPath);
    const heading = object ? `${object.title} — ${objectLocation(withObjectUrl(object, entry.webUrl))}` : annotation.docPath ?? annotation.file;
    console.log([heading, ...annotationLines(annotation, '  ')].join('\n'));
  }
  console.log(`共 ${rows.length} 条批注`);
}

async function handleAnnotate(vaults, params) {
  const options = {}, words = [];
  for (let i = 0; i < params.length; i++) {
    if (params[i] === '--author' || params[i] === '--quote') {
      if (i + 1 >= params.length) throw new Error(`${params[i]} 缺少参数`);
      options[params[i].slice(2)] = params[++i];
    } else if (params[i].startsWith('--')) throw new Error(`未知 annotate 选项: ${params[i]}`);
    else words.push(params[i]);
  }
  const [target, ...content] = words;
  if (!target || !content.join(' ').trim()) throw new Error('用法: infohub annotate <ID或路径> --author <作者> [--quote <原文>] <内容>');
  if (!options.author?.trim() || /[\r\n]/.test(options.author)) throw new Error('--author 必须是单行文字，写明是谁（Agent 写角色、模型或会话）');
  const document = await resolveDocument(vaults, target);
  const text = displayText(await readFile(path.join(document.entry.root, ...document.docPath.split('/')), 'utf8'));
  let selection = {};
  if (options.quote !== undefined) {
    const quote = displayText(options.quote);
    const at = text.indexOf(quote);
    if (!quote || at < 0) throw new Error(`原文在 ${document.docPath} 里找不到: ${options.quote}`);
    if (text.indexOf(quote, at + 1) >= 0) throw new Error('原文在文档里出现多处，请加长到只出现一次');
    selection = selectionContext(text, at, at + quote.length);
  }
  const now = new Date(), id = newAnnotationId(now), relative = annotationPath(id);
  const file = path.join(document.entry.root, ...relative.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, serializeAnnotation({ target: document.target, ...selection, author: options.author.trim(), created: now.toISOString(), content: content.join(' ') }), { flag: 'wx' });
  console.log(`已写批注 ${id}: ${path.join(document.entry.root, relative)}`);
  console.log('它只在工作区里，随这次改动一起提交推送');
}

async function handleAnnotationDelete(vaults, id) {
  const found = vaults.find(({ vault }) => vault.index.annotations.some(annotation => annotation.id === id));
  if (!found) throw new Error(`找不到批注: ${id}`);
  const file = path.join(found.root, ...annotationPath(id).split('/'));
  await unlink(file);
  console.log(`已删除批注 ${id}: ${file}`);
  console.log('它只在工作区里删除，和修正文档的改动一起提交推送');
}

async function checkVaults(entries, paths, plugins, apis) {
  const targets = new Map();
  if (!paths.length) for (const entry of entries) targets.set(entry, []);
  for (const input of paths) {
    const absolute = await realpath(input);
    const entry = repositoryForPath(entries, absolute);
    if (!entry) throw new Error(`路径不在库内: ${input}`);
    if (!targets.has(entry)) targets.set(entry, []);
    targets.get(entry).push(absolute);
  }

  for (const entry of targets.keys()) await startSync(entry.root, false);
  await onBriefOrCheck(plugins, apis);
  let exit = 0;
  for (const [entry, files] of targets) {
    exit = Math.max(exit, await handleCheck({ ...entry, vault: await loadVault(entry.root) }, files, plugins, apis));
  }
  return exit;
}

function restartBrief(argv, originalPath) {
  // Load the updated command and all its imports in a fresh Node process.
  const script = `import { run } from ${JSON.stringify(import.meta.url)}; await run(process.argv.slice(2), true);`;
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', script, '--', '.', ...argv],
    { stdio: 'inherit', windowsHide: true, env: { ...process.env, PATH: originalPath } });
  if (child.error) throw child.error;
  if (child.signal) throw new Error(`更新后的 brief 已中断：${child.signal}`);
  return child.status;
}

export async function main(argv = process.argv.slice(2), updated = false) {
  const { root: cliRoot, args } = parseCliArgs(argv);
  const [command, ...params] = args;

  const originalPath = process.env.PATH ?? '';
  const config = await readConfig();
  if (!command || command === 'help') {
    const { commands } = await loadPlugins(config?.plugins, BUILTIN_COMMANDS);
    console.log(usage(commands));
    return command === 'help' ? 0 : 1;
  }
  if (!cliRoot && !config) throw new Error('未指定 InfoHub 根目录；请使用 --root <dir> 或运行 scripts/install.mjs。');
  await configureRuntime(config);
  const configured = config && (!cliRoot || config.repositories) ? repositoryConfig(config) : [];
  const installed = config?.runtime?.cli === import.meta.filename;
  if (command === 'brief') {
    if (!params[0]) throw new Error('brief 命令缺少 <项目> 参数');
    if (installed && !updated && await updateTool(toolRoot)) return restartBrief(argv, originalPath);
  }
  const usePlugins = command === 'brief' || command === 'check' || !BUILTIN_COMMANDS.has(command);
  const { commands, plugins } = await loadPlugins(usePlugins ? config?.plugins : undefined, BUILTIN_COMMANDS);
  const apis = pluginApis(plugins, import.meta.filename, originalPath, configured);

  let entries;
  if (cliRoot) {
    const root = await realpath(cliRoot);
    const matching = configured.find(entry => entry.root === root || entry.root === path.resolve(cliRoot));
    entries = [matching || { root }];
  } else {
    entries = await resolveRepositories(configured);
  }
  const local = repositoryForPath(entries, process.cwd()) || entries[0];

  if (command === 'sync') { await syncCommand(local.root, params); return 0; }
  if (command === 'check') return await checkVaults(entries, params, plugins, apis);
  if (commands.has(command)) {
    const { pluginName, run } = commands.get(command);
    return await run({ args: params, repositories: entries, local }, apis.get(pluginName));
  }
  if (!BUILTIN_COMMANDS.has(command)) {
    console.error(`未知命令: ${command}\n\n${usage(commands)}`);
    return 1;
  }
  if (command === 'brief') {
    for (const { root } of entries) await startSync(root, true);
    if (installed) {
      const personalRoot = configured.find(entry => entry.personal)?.root;
      await writeResident(toolRoot, homedir(), personalRoot);
      if (updated) {
        const { installSkills } = await import('../scripts/install-skills.mjs');
        await installSkills(toolRoot, homedir(), personalRoot);
      }
    }
  }

  if (command === 'annotations' && params[0] !== 'delete') for (const entry of entries) await startSync(entry.root, true);

  const vaults = await Promise.all(entries.map(async entry => ({ ...entry, vault: await loadVault(entry.root) })));
  switch (command) {
    case 'annotations':
      if (params[0] === 'delete') {
        if (params.length !== 2) throw new Error('用法: infohub annotations delete <批注ID>');
        await handleAnnotationDelete(vaults, params[1]);
      } else await handleAnnotations(vaults, params);
      return 0;
    case 'annotate':
      await handleAnnotate(vaults, params);
      return 0;
    case 'brief': {
      const project = resolveProject(vaults, params[0]);
      const entry = vaults.find(({ vault }) => vault.index.objects.get(project.id) === project);
      await onBriefOrCheck(plugins, apis);
      await handleBrief(entry, project);
      return 0;
    }
    case 'find':
      handleFind(vaults, params);
      return 0;
    case 'overview':
      if (params.length) throw new Error('overview 命令不接受参数');
      handleOverview(vaults.find(entry => entry.root === local.root).vault, local);
      return 0;
    case 'around':
      handleAround(vaults, params);
      return 0;
    case 'get': {
      const target = params.find(arg => arg !== '--json');
      if (!target) throw new Error('get 命令缺少 ID 或路径参数');
      const entry = objectVault(vaults, target);
      if (!entry) throw new Error(`找不到对象: ${target}`);
      await handleGet(entry.vault, target, params.includes('--json'), entry);
      return 0;
    }
  }
}

export async function run(argv, updated) {
  try {
    process.exitCode = await main(argv, updated);
  } catch (err) {
    console.error(`错误: ${err.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) await run();
