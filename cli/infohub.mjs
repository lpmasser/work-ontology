#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { realpathSync } from 'node:fs';
import { realpath, readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { configureRuntime, readConfig } from '../core/runtime.mjs';
import { loadVault } from '../core/vault.mjs';
import { buildOverview } from '../core/overview.mjs';
import { isUnfinishedWork, needsUserDecision, searchAround } from '../core/engine.js';
import { findSummaryCli } from '../summary/codexhost.mjs';
import { ensureSummary, runSummary, setSubscription } from '../summary/loop.mjs';
import { resolveProject, resolveObjectId, filterObjects, objectVault, queryFindVaults, queryGet, queryAroundVaults, documentAnnotations } from '../core/query.mjs';
import { checkPaths, selectIssues } from '../core/validation.mjs';
import { annotationSummary, annotationPath, newAnnotationId, serializeAnnotation, selectionContext, displayText, documentObjectId } from '../core/annotations.mjs';
import { withObjectUrl, objectLocation, normalizeWebUrl } from '../core/links.mjs';
import { command as syncCommand, concerns } from '../sync/command.mjs';
import { ensureOnDemand } from '../sync/on-demand.mjs';
import { git, REMOTE_PREFIX } from '../sync/git.mjs';
import { modelCopy, checkModelCopy, publishModelCopy } from '../sync/model-copy.mjs';
import { writeResident, TEAM_SOURCE } from '../core/resident.mjs';

const USAGE = `用法: infohub <命令> [参数...]

命令:
  brief <项目>                                              获取项目开工说明（项目 ID 或 title）
  find [文本] [--type <类>] [--project <项目>] [--where <k=v>]... 查找对象
  overview                                                 工作台汇总（JSON，同一次文档库快照）
  around <ID或路径>... [--relation <关系>] [--direction outgoing|incoming] [--include-archived] 查询关联对象（默认不含 archive/ 下的需求和工作）
  get <ID或路径>                                             获取对象路径、全部属性和它的批注
  annotations [项目|ID|路径]                                 列出批注（先拉一次远端）；不给参数列出全部
  annotate <ID或路径> --author <作者> [--quote <原文>] <内容>  写一条批注（只改工作区，随修正一起提交）
  annotations delete <批注ID>                                删除一条批注（只改工作区，随修正一起提交）
  check [路径...]                                           校验对象与模型（有错误退出码 1；含能力页时附自查提示）
  subscribe <工作 ID>                                       给这件工作现在的负责会话恢复订阅工作汇总
  unsubscribe <工作 ID>                                     退订工作汇总（工作暂停时用；换了负责会话会自动给新人订上）
  sync run|status|logs                               前台同步或查看状态（brief/check 按需启动；服务器由 Docker 托管）
  model publish                                            发布共享模型副本并一起提交暂存的个人库改动
  help                                                     显示帮助信息

选项:
  --root <目录>                                             指定 InfoHub 根目录（覆盖配置文件）
  find/get/around --json                                    输出带 version 的查询 JSON
  find --where-not <k=v> [--has <字段>]                     排除匹配值；要求字段非空，可重复
`;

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

  // 规范与方法的相关规则：project_id 是该项目，或 applies_to 包含该项目或属于该项目的对象
  const relatedOfType = type => [...vault.index.objects.values()].filter(obj => obj.type === type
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
  console.log(JSON.stringify(buildOverview(vault.index, new Date(), { webUrl: config?.webUrl })));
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
    const displayVal = Array.isArray(val) ? val.join(', ') : val;
    console.log(`${key}: ${displayVal}`);
  }
  if (snapshot.annotations.length) {
    console.log(`批注 (${snapshot.annotations.length}):`);
    for (const annotation of snapshot.annotations) console.log(annotationLines(annotation, '  ').join('\n'));
  }
}

async function handleSubscription(root, index, id, subscribed) {
  const object = id && index.objects.get(id);
  if (!object || object.type !== 'work_item') throw new Error(`找不到工作对象：${id ?? ''}`);
  const owner = object.frontmatter.owner_thread;
  if (!owner) throw new Error(`${id} 没有负责会话（owner_thread），没有订阅可改`);
  await setSubscription(root, { id, owner }, subscribed);
  console.log(subscribed
    ? `已订阅：${object.title} 的工作汇总发给 ${owner}`
    : `已退订：${object.title} 不再给 ${owner} 发工作汇总；换了负责会话会自动给新人订上`);
  return 0;
}

const CAPABILITY_SELF_CHECK_REF = 'ontology/InfoHub文档约定.md#写能力页前的自查';
const SHARED_CAPABILITY_SELF_CHECK_REF = 'ontology/本体总纲.md#写能力页前的自查';

function printCapabilityCheckHints(vault, targets, reference) {
  if (!targets.length) return;
  const byPath = new Map([...vault.index.objects.values()].map(obj => [obj.path, obj]));
  const capabilities = [...new Set(targets)]
    .map(target => byPath.get(target))
    .filter(obj => obj?.type === 'capability');
  if (!capabilities.length) return;
  const dependsOn = vault.model.relations.depends_on;
  const hasDependsOn = Boolean(dependsOn && (dependsOn.sourceTypes.includes('capability') || dependsOn.targetTypes.includes('capability')));
  for (const cap of capabilities) {
    console.log('');
    console.log(`能力页自查提示：${cap.title} — ${cap.path}`);
    console.log(`  自查清单：${reference}`);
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

async function handleCheck({ vault, root }, paths, reference) {
  const targets = await checkPaths(root, paths, vault.model);
  const issues = paths.length ? selectIssues(vault.index.issues, targets) : vault.index.issues;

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
  printCapabilityCheckHints(vault, targets, reference);
  return issues.length === 0 ? 0 : 1;
}

function contains(root, absolute) {
  const relative = path.relative(root, absolute);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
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
  const owner = absolute && vaults.find(({ root }) => contains(root, absolute));
  if (!owner) throw new Error(`找不到对象或库内文件: ${target}`);
  const docPath = path.relative(owner.root, absolute).split(path.sep).join('/');
  return { entry: owner, docPath, target: documentObjectId(await readFile(absolute, 'utf8')) ?? docPath };
}

async function handleAnnotations(vaults, params) {
  const [target, ...rest] = params;
  if (rest.length) throw new Error('annotations 只接受一个项目、ID 或路径');
  let rows = vaults.flatMap(entry => entry.vault.index.annotations.map(annotation => ({ entry, annotation })));
  const projects = vaults.flatMap(({ vault }) => [...vault.index.objects.values()].filter(o => o.type === 'project'));
  const project = target && projects.find(p => p.id === target || p.title === target);
  if (project) {
    rows = rows.filter(({ entry, annotation }) => [...entry.vault.index.objects.values()].some(object => object.path === annotation.docPath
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

async function configuredVaults(config, cliRoot) {
  const entries = [
    { root: config.root, shared: Boolean(config.team), webUrl: normalizeWebUrl(config.webUrl) },
    { root: config.personalRoot, personal: true, webUrl: normalizeWebUrl(config.personalWebUrl) },
  ].filter(entry => entry.root);
  if (!cliRoot) return Promise.all(entries.map(async entry => ({ ...entry, root: await realpath(entry.root) })));
  const root = await realpath(cliRoot);
  const entry = entries.find(entry => [root, path.resolve(cliRoot)].includes(path.resolve(entry.root)));
  return [{ ...entry, root, webUrl: entry ? entry.webUrl : entries.length < 2 ? normalizeWebUrl(config.webUrl) : undefined }];
}

async function checkVaults(entries, paths, config, summaryCli) {
  const targets = new Map();
  if (!paths.length) for (const entry of entries) targets.set(entry, []);
  for (const input of paths) {
    const absolute = await realpath(input);
    const entry = entries.find(({ root }) => contains(root, absolute));
    if (!entry) throw new Error(`路径不在库内: ${input}`);
    if (!targets.has(entry)) targets.set(entry, []);
    targets.get(entry).push(absolute);
  }

  const personal = [...targets.keys()].find(entry => entry.personal);
  const shared = personal && await realpath(config.root);
  if (personal) {
    await startSync(shared, true);
    await checkModelCopy(personal.root, await modelCopy(shared));
  }
  let exit = 0;
  for (const [entry, files] of targets) {
    if (!entry.shared || !personal) await startSync(entry.root, false);
    if (!config.team || entry.personal) await ensureSummary(entry.root, { cli: summaryCli });
    let reference = CAPABILITY_SELF_CHECK_REF;
    if (entry.shared) reference = SHARED_CAPABILITY_SELF_CHECK_REF;
    if (entry.personal) reference = path.join(shared, SHARED_CAPABILITY_SELF_CHECK_REF);
    exit = Math.max(exit, await handleCheck({ ...entry, vault: await loadVault(entry.root) }, files, reference));
  }
  return exit;
}

export async function main(argv = process.argv.slice(2)) {
  const { root: cliRoot, args } = parseCliArgs(argv);
  const [command, ...params] = args;

  if (!command || command === 'help') {
    console.log(USAGE);
    return command === 'help' ? 0 : 1;
  }

  const config = await readConfig() || {};
  if (!cliRoot && !config.root) throw new Error('未指定 InfoHub 根目录；请使用 --root <dir> 或运行 scripts/install.mjs。');
  const summaryCli = !config.team || config.personalRoot ? findSummaryCli() : null;
  await configureRuntime(config);
  const entries = await configuredVaults(config, cliRoot);
  const primary = entries[0];
  const local = entries.find(({ root }) => contains(root, process.cwd())) || primary;

  if (command === 'sync') { await syncCommand(local.root, params); return 0; }
  if (command === 'check') return await checkVaults(entries, params, config, summaryCli);
  if (command === 'model') {
    if (!config.modelPublisher || cliRoot || params.length !== 1 || params[0] !== 'publish') {
      throw new Error('只有配置为发布端的双库安装可运行 infohub model publish');
    }
    await startSync(primary.root, true);
    await publishModelCopy(config.personalRoot, await modelCopy(primary.root), { includeStaged: true });
    await startSync(config.personalRoot, false);
    return 0;
  }

  if (command === 'summary' && params[0] === 'run') {
    if (config.team && !local.personal) throw new Error('共享库不启用工作汇总');
    await runSummary(local.root);
    return 0;
  }
  if (command === 'brief') {
    if (!params[0]) throw new Error('brief 命令缺少 <项目> 参数');
    if (primary.shared) {
      const shared = primary.root;
      const personal = entries.find(entry => entry.personal)?.root;
      await startSync(shared, true);
      if (personal) await startSync(personal, true);
      const teamSource = (await git(shared, ['show', `${REMOTE_PREFIX}main:${TEAM_SOURCE}`])).stdout;
      await writeResident(shared, homedir(), { teamSource, personalRoot: config.personalRoot });
      if (personal && config.modelPublisher) await publishModelCopy(personal, await modelCopy(shared));
    } else if (entries.length === 1) {
      await startSync(primary.root, true);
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
      if (!config.team || entry.personal) await ensureSummary(entry.root, { cli: summaryCli });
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
    case 'subscribe':
    case 'unsubscribe': {
      const entry = config.team ? vaults.find(entry => entry.personal) : vaults[0];
      if (!entry) throw new Error('共享库不启用工作汇总');
      return await handleSubscription(entry.root, entry.vault.index, params[0], command === 'subscribe');
    }
    default:
      console.error(`未知命令: ${command}\n\n${USAGE}`);
      return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    const exitCode = await main();
    process.exitCode = exitCode;
  } catch (err) {
    console.error(`错误: ${err.message}`);
    process.exitCode = 1;
  }
}
