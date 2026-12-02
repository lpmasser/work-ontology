#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { lstat, readlink, readdir, mkdir, symlink, writeFile, readFile, realpath, unlink } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { npm } from './npm.mjs';
import { installCommand } from './install-command.mjs';
import { retireSyncService } from './retire-sync-service.mjs';
import { retireWorkbench } from './retire-workbench.mjs';
import { normalizeWebUrl, webUsers } from '../core/links.mjs';
import { git, ensureInfoHub } from './install-source.mjs';
import { writeResident, TEAM_SOURCE } from '../core/resident.mjs';
import { REMOTE_PREFIX } from '../sync/git.mjs';
export { renderResident, mergeResident } from '../core/resident.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillDir = path.join(repoRoot, 'skill');
const SKILL_TARGETS = [
  ['.codex', '.codex/skills'], ['.claude', '.claude/skills'],
  ['.config/opencode', '.config/opencode/skills'], ['.gemini', '.gemini/config/skills'],
  ['.dsh', '.dsh/skills'], ['.pi/agent', '.pi/agent/skills'], ['.zcode', '.zcode/skills'],
];

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--team') { options.team = true; continue; }
    if (argv[i] === '--model-publisher') { options.modelPublisher = true; continue; }
    const key = { '--root': 'root', '--personal-root': 'personalRoot', '--personal-web-url': 'personalWebUrl', '--personal-web-user': 'personalWebUser', '--infohub-url': 'infohubUrl', '--web-url': 'webUrl', '--web-user': 'webUser' }[argv[i]];
    if (key && argv[i + 1] && !argv[i + 1].startsWith('--')) options[key] = argv[++i];
    else throw new Error(`未知选项或缺少值：${argv[i]}。用法：node scripts/install.mjs [--root <目录>] [--infohub-url <SSH地址>] [--web-url <网页地址>] [--web-user <网页用户名>] [--team [--personal-root <目录>] [--model-publisher]]`);
  }
  if (options.webUrl !== undefined) options.webUrl = normalizeWebUrl(options.webUrl);
  if (options.personalWebUrl !== undefined) options.personalWebUrl = normalizeWebUrl(options.personalWebUrl);
  if (options.personalWebUser !== undefined) webUsers({ webUser: options.personalWebUser });
  if (options.webUser !== undefined) webUsers({ webUser: options.webUser });
  return options;
}

async function linkSkill(source, target) {
  await mkdir(path.dirname(target), { recursive: true });

  let stats = null;
  try {
    stats = await lstat(target);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  if (stats) {
    if (stats.isSymbolicLink()) {
      const linkDest = await readlink(target);
      const resolved = path.resolve(path.dirname(target), linkDest);
      if (await realpath(target) === await realpath(source)) {
        console.log(`链接已存在且指向同处，跳过: ${target}`);
        return;
      }
      if (path.basename(target) === 'infohub') {
        let owner;
        try { owner = JSON.parse(await readFile(path.join(resolved, '../package.json'), 'utf8')); }
        catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (owner?.name === 'work-ontology') {
          await unlink(target);
          await symlink(source, target, platform() === 'win32' ? 'junction' : 'dir');
          console.log(`已更新 InfoHub 工具源码链接: ${target} -> ${source}`); return;
        }
      }
      throw new Error(`目标已存在且指向其他路径 (${resolved})，中止: ${target}`);
    }
    throw new Error(`目标已存在且不是符号链接，中止: ${target}`);
  }

  const linkType = platform() === 'win32' ? 'junction' : 'dir';
  await symlink(source, target, linkType);
  console.log(`已创建链接: ${target} -> ${source}`);
}

function installPrePush(root, node) {
  const hook = git(['rev-parse', '--path-format=absolute', '--git-path', 'hooks/pre-push'], root);
  if (path.relative(root, hook).startsWith('..' + path.sep)) throw new Error(`共享库的钩子目录必须在库内: ${hook}`);
  const marker = '# Installed by work-ontology';
  if (existsSync(hook) && !readFileSync(hook, 'utf8').split('\n').includes(marker)) {
    throw new Error(`已有 pre-push 钩子: ${hook}`);
  }
  const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\n${marker}\nexec ${quote(node)} ${quote(path.join(repoRoot, 'sync/pre-push.mjs'))} "$@"\n`, { mode: 0o755 });
  git(['config', 'infohub.shared', 'true'], root);
}

export async function installCli(rootArg, userHome = homedir(), repository, web = {}) {
  // npm owns the platform-specific global shims. Keep them outside Node's
  // version directory so changing mise/nvm versions cannot remove the command.
  npm(['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: repoRoot, stdio: 'inherit' });
  const command = await installCommand(repoRoot, userHome);

  const root = path.resolve(rootArg);

  // 2. 常驻指令（在链接 Skill 之前，以免链接步骤建出的目录被误当成已安装的 harness）
  if (web.team) {
    git(['fetch', '--no-tags', 'origin', `+refs/heads/main:${REMOTE_PREFIX}main`], root);
    const teamSource = git(['show', `${REMOTE_PREFIX}main:${TEAM_SOURCE}`], root);
    await writeResident(root, userHome, { teamSource, personalRoot: web.personalRoot });
    installPrePush(root, command.node);
  } else {
    await writeResident(root, userHome);
  }

  // 3. Skill 链接：infohub 来自工具仓，其余扫 InfoHub/skills/ 全目录，只链接已安装的 harness。
  const netcattySkill = path.join(root, 'skills/netcatty-ssh');
  const skills = [['infohub', skillDir]];
  if (!web.team) {
    npm(['ci', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund'], { cwd: netcattySkill, stdio: 'inherit' });
    for (const entry of await readdir(path.join(root, 'skills'))) {
      if (entry.startsWith('.') || entry === 'infohub') continue;
      const source = path.join(root, 'skills', entry);
      if (existsSync(path.join(source, 'SKILL.md'))) skills.push([entry, source]);
    }
  }
  for (const [harness, directory] of SKILL_TARGETS) {
    if (!existsSync(path.join(userHome, harness))) continue;
    for (const [name, source] of skills) await linkSkill(source, path.join(userHome, directory, name));
  }
  const config = path.join(userHome, '.config/netcatty-ssh/config.json');
  if (!web.team && !existsSync(config)) console.log(`netcatty-ssh 凭据尚未配置（不影响接入）：请创建 ${config}，填写 endpoint、username、password、vaultPassword。说明：${path.join(netcattySkill, 'SKILL.md')}`);

  // 4. 写 ~/.config/infohub/config.json
  const configDir = path.join(userHome, '.config', 'infohub');
  const configFile = path.join(configDir, 'config.json');
  await mkdir(configDir, { recursive: true });
  let prior = {};
  try { prior = JSON.parse(await readFile(configFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  const runtime = { node: command.node, git: command.git, cli: path.join(repoRoot, 'cli', 'infohub.mjs') };
  const sameMode = Boolean(prior.team) === Boolean(web.team);
  const webUrl = normalizeWebUrl(web.webUrl ?? (sameMode ? prior.webUrl : undefined));
  const webUser = web.webUser ?? (sameMode ? prior.webUser : undefined);
  webUsers({ webUser });
  const configData = { root, runtime, repository: repository || prior.repository, webUrl, webUser };
  if (web.team) Object.assign(configData, {
    team: true, personalRoot: web.personalRoot, modelPublisher: web.modelPublisher,
    personalWebUrl: web.personalWebUrl ?? (prior.team ? prior.personalWebUrl : prior.webUrl),
    personalWebUser: web.personalWebUser ?? (prior.team ? prior.personalWebUser : prior.webUser),
  });
  await writeFile(configFile, JSON.stringify(configData, null, 2) + '\n', 'utf8');
  console.log(`已更新配置: ${configFile}`);
  return runtime;
}

export async function install(argv = process.argv.slice(2)) {
  let step = '检查运行环境';
  try {
    const options = parseArgs(argv);
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 24 || (major === 24 && minor < 11)) throw new Error('请安装 Node.js 24 LTS（24.11+）或以上（包含 npm）');
    const version = git(['--version']).match(/(\d+)\.(\d+)/);
    if (!version || Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 38)) throw new Error('请安装 Git 2.38 或以上');
    const userHome = homedir();
    let prior = {};
    try { prior = JSON.parse(await readFile(path.join(userHome, '.config/infohub/config.json'), 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    options.team ??= prior.team;
    options.personalRoot ??= prior.personalRoot;
    options.modelPublisher ??= prior.modelPublisher;
    if (options.personalRoot && !options.team) throw new Error('--personal-root 需与 --team 一起使用');
    if (options.modelPublisher && !options.personalRoot) throw new Error('--model-publisher 需要 --personal-root');
    const sameMode = Boolean(prior.team) === Boolean(options.team);
    const infohubUrl = options.infohubUrl || (sameMode ? prior.repository : undefined);
    if (!infohubUrl) throw new Error('首次接入请用 --infohub-url <InfoHub Git 地址> 指定内容仓库；以后从用户配置读取，不从工具仓库推算。');
    const root = path.resolve(options.root || (sameMode ? prior.root : undefined) || path.join(repoRoot, '..', options.team ? 'InfoHub-shared' : 'InfoHub'));
    if (options.personalRoot) {
      options.personalRoot = await realpath(options.personalRoot);
      const personalDir = git(['rev-parse', '--show-toplevel'], options.personalRoot);
      if (await realpath(personalDir) !== options.personalRoot) throw new Error('--personal-root 必须是 Git 工作副本根目录');
      if (path.relative(options.personalRoot, root) === '') throw new Error('共享库和个人库必须是不同的副本');
    }
    step = '读取或克隆 InfoHub'; console.log(`\n[1/4] ${step}`);
    await ensureInfoHub(root, infohubUrl);
    step = '安装 CLI、Skill 和常驻指令'; console.log(`\n[2/4] ${step}`);
    await installCli(root, userHome, infohubUrl, options);
    step = '迁移旧桌面工作台'; console.log(`\n[3/4] ${step}`);
    if (!options.team || options.personalRoot) await retireWorkbench(options.personalRoot || root);
    step = '退役旧系统同步服务'; console.log(`\n[4/4] ${step}`);
    if (!options.team || options.personalRoot) await retireSyncService(options.personalRoot || root);
    console.log(`\n接入已配置。InfoHub：${root}；brief/check 按需启动同步，干净闲置后自行退出；网页阅读和编辑。`);
  } catch (e) {
    throw new Error(`[${step}] ${e.message}\n修正后重跑同一 install 命令即可；已有副本和同步身份不会被覆盖。首次同步时已有未提交内容仍须明确确认。`);
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await install();
  } catch (err) {
    console.error(`安装失败: ${err.message}`);
    process.exit(1);
  }
}
