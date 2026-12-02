#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { npm } from './npm.mjs';
import { installCommand } from './install-command.mjs';
import { installSkills } from './install-skills.mjs';
import { retireSyncService } from './retire-sync-service.mjs';
import { retireWorkbench } from './retire-workbench.mjs';
import { configPath, readConfig } from '../core/runtime.mjs';
import { repositoryConfig, resolveRepositories } from '../core/repositories.mjs';
import { git, ensureInfoHub } from './install-source.mjs';
import { writeResident } from '../core/resident.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');

function installPrePush(root, node) {
  const hook = git(['rev-parse', '--path-format=absolute', '--git-path', 'hooks/pre-push'], root);
  if (path.relative(root, hook).startsWith('..' + path.sep)) throw new Error(`InfoHub 钩子目录必须在库内: ${hook}`);
  const marker = '# Installed by work-ontology';
  if (existsSync(hook) && !readFileSync(hook, 'utf8').split('\n').includes(marker)) {
    throw new Error(`已有 pre-push 钩子: ${hook}`);
  }
  const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\n${marker}\nexec ${quote(node)} ${quote(path.join(repoRoot, 'sync/pre-push.mjs'))} "$@"\n`, { mode: 0o755 });
}

export async function installCli(repositories, userHome = homedir()) {
  // npm owns the platform-specific global shims.
  npm(['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: repoRoot, stdio: 'inherit' });
  const command = await installCommand(repoRoot, userHome);
  const personalRoot = repositories.find(entry => entry.personal)?.root;
  await writeResident(repoRoot, userHome, personalRoot);

  if (personalRoot) {
    const netcatty = path.join(personalRoot, 'skills/netcatty-ssh');
    if (existsSync(path.join(netcatty, 'SKILL.md'))) {
      npm(['ci', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund'], { cwd: netcatty, stdio: 'inherit' });
      const config = path.join(userHome, '.config/netcatty-ssh/config.json');
      if (!existsSync(config)) console.log(`netcatty-ssh 凭据尚未配置（不影响接入）：请创建 ${config}，说明：${path.join(netcatty, 'SKILL.md')}`);
    }
  }
  await installSkills(repoRoot, userHome, personalRoot);

  for (const { root, personal } of repositories) {
    git(['config', 'infohub.shared', String(!personal)], root);
    if (!personal) installPrePush(root, command.node);
  }

  const file = configPath(userHome);
  const runtime = { node: command.node, git: command.git, cli: path.join(repoRoot, 'cli/infohub.mjs') };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ repositories, runtime }, null, 2) + '\n', 'utf8');
  console.log(`已更新配置: ${file}`);
}

export async function install(argv = process.argv.slice(2)) {
  if (argv.length && (argv.length !== 2 || argv[0] !== '--config' || argv[1].startsWith('--'))) {
    throw new Error('用法：node scripts/install.mjs [--config <JSON路径>]');
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 24 || (major === 24 && minor < 11)) throw new Error('请安装 Node.js 24 LTS（24.11+）或以上（包含 npm）');
  const version = git(['--version']).match(/(\d+)\.(\d+)/);
  if (!version || Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 38)) throw new Error('请安装 Git 2.38 或以上');
  const userHome = homedir();
  const config = await readConfig(argv[1]);
  if (!config) throw new Error('首次接入请用 --config <JSON路径> 提供 repositories 配置');
  const repositories = repositoryConfig(config);

  console.log('读取或克隆 InfoHub 库');
  for (const { root, repository } of repositories) await ensureInfoHub(root, repository);
  const resolved = await resolveRepositories(repositories);
  console.log('安装 CLI、Skill 和常驻指令');
  await installCli(resolved, userHome);

  const personalRoot = resolved.find(entry => entry.personal)?.root;
  if (personalRoot) {
    console.log('迁移旧桌面工作台并退役旧系统同步服务');
    await retireWorkbench(personalRoot);
    await retireSyncService(personalRoot);
  }
  console.log('接入已配置。brief/check 按需启动同步，干净闲置后自行退出。');
}

if (process.argv[1] && await realpath(process.argv[1]) === import.meta.filename) {
  try {
    await install();
  } catch (err) {
    console.error(`安装失败: ${err.message}`);
    process.exitCode = 1;
  }
}
