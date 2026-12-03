import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, symlink, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { renderResident, mergeResident } from '../core/resident.mjs';
import { commandLocation } from './install-command.mjs';
import { npm } from './npm.mjs';

const ENTRY = `---
title: "个人做事与协作原则"
---

# 个人做事与协作原则

说明。

## 常驻指令

### 个人库

\`{{INFOHUB_ROOT}}\` 是上下文层。

### Agent 协作

- 规则。

## 维护与接入

不应出现在输出里。
`;

const BASE = '# InfoHub 使用与接入\n\n## 常驻指令\n\n### InfoHub\n\n工具指令。\n';

test('renderResident 只取常驻指令一节，替换路径并把三级标题提成一级', () => {
  const out = renderResident(BASE, ENTRY, '/data/InfoHub');
  assert.match(out, /^<!-- infohub:begin .*work-ontology/);
  assert.match(out, /<!-- infohub:end -->\n$/);
  assert.match(out, /\n# InfoHub\n/);
  assert.match(out, /\n# Agent 协作\n/);
  assert.match(out, /`\/data\/InfoHub` 是上下文层/);
  assert.doesNotMatch(out, /维护与接入|不应出现|\{\{INFOHUB_ROOT\}\}/);
});

test('mergeResident 只替换生成段，保留标记外手写的内容', () => {
  const block = renderResident(BASE, ENTRY, '/new');
  const old = '手写前言\n\n' + renderResident(BASE, ENTRY, '/old') + '\n# 手写补充\n';
  const out = mergeResident(old, block);
  assert.equal(out, '手写前言\n\n' + block + '\n# 手写补充\n');
  assert.equal(mergeResident('手写指令\n', block), '手写指令\n\n' + block);
  const manual = '手写指令  \n\n\n';
  assert.equal(mergeResident(manual, block), manual + block);
});

test('renderResident 缺少常驻指令一节时报错', () => {
  assert.throws(() => renderResident('# 空\n'), /常驻指令/);
});

test('安装全局命令并只给已安装的 harness 写常驻指令', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'infohub-home-'));
  const root = await mkdtemp(path.join(tmpdir(), 'infohub-root-'));
  t.after(() => Promise.all([home, root].map(p => rm(p, { recursive: true, force: true }))));
  await mkdir(path.join(root, 'AI开发工程化'), { recursive: true });
  await writeFile(path.join(root, 'AI开发工程化', '个人做事与协作原则.md'), ENTRY);
  const packagedSkill = path.join(root, 'skills/packaged-skill');
  await mkdir(packagedSkill, { recursive: true });
  await writeFile(path.join(packagedSkill, 'SKILL.md'), '# Packaged Skill fixture\n');
  const skillPackage = {
    name: 'skill-fixture', version: '1.0.0', private: true,
    dependencies: { 'skill-required': 'file:./required' },
    optionalDependencies: { 'skill-optional': 'file:./optional' }
  };
  const lock = { name: skillPackage.name, version: skillPackage.version, lockfileVersion: 3, packages: { '': skillPackage } };
  for (const [name, directory, metadata] of [
    ['skill-required', 'required', {}], ['skill-optional', 'optional', { optional: true }]
  ]) {
    const dependency = { name, version: '1.0.0' };
    await mkdir(path.join(packagedSkill, directory));
    await writeFile(path.join(packagedSkill, directory, 'package.json'), JSON.stringify(dependency));
    lock.packages[directory] = { ...dependency, ...metadata };
    lock.packages[`node_modules/${name}`] = { resolved: directory, link: true, ...metadata };
  }
  await writeFile(path.join(packagedSkill, 'package.json'), JSON.stringify(skillPackage));
  await writeFile(path.join(packagedSkill, 'package-lock.json'), JSON.stringify(lock));
  await mkdir(path.join(home, '.codex'), { recursive: true });
  await mkdir(path.join(home, '.pi/agent'), { recursive: true });
  for (const rel of ['.gemini/antigravity-cli', '.dsh', '.zcode', '.config/opencode']) {
    await mkdir(path.join(home, rel), { recursive: true });
  }
  const xdgConfig = path.join(home, 'custom config');
  const openCode = path.join(xdgConfig, 'opencode');
  await mkdir(openCode, { recursive: true });
  const instructions = [
    path.join(openCode, 'AGENTS.md'),
    path.join(home, '.gemini/GEMINI.md'),
    path.join(home, '.dsh/AGENTS.md'),
    path.join(home, '.zcode/AGENTS.md'),
  ];
  const prefix = '手写前言  \n\n';
  const suffix = '\n\n手写附记  \n';
  for (const file of instructions) {
    await writeFile(file, prefix + '<!-- infohub:begin old -->\n过期指令\n<!-- infohub:end -->' + suffix);
  }
  const appData = path.join(home, 'AppData/Roaming');
  const oldPrefix = path.join(home, 'node-v1');
  const nextNodeBin = path.join(home, 'node-v2/bin');
  await mkdir(nextNodeBin, { recursive: true });
  const nextNode = path.join(nextNodeBin, process.platform === 'win32' ? 'node.exe' : 'node');
  if (process.platform === 'win32') await copyFile(process.execPath, nextNode);
  else await symlink(process.execPath, nextNode);
  const shims = path.join(home, 'shims');
  await symlink(path.dirname(process.execPath), shims, process.platform === 'win32' ? 'junction' : 'dir');
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdgConfig, APPDATA: appData, PATH: [shims, process.env.PATH].join(path.delimiter), npm_config_prefix: oldPrefix, NPM_CONFIG_PREFIX: oldPrefix };
  delete env.OPENCODE_CONFIG_DIR;
  const repo = path.resolve(import.meta.dirname, '..');
  npm(['link', '--no-audit', '--no-fund'], { cwd: repo, env, stdio: 'pipe' });
  const script = new URL('./install.mjs', import.meta.url).href;
  const git = spawnSync('git', ['init', '--initial-branch=main'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { installCli } = await import(${JSON.stringify(script)}); await installCli([{ root: process.argv[1], repository: "fixture", personal: true }]);`, root], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ['.codex/AGENTS.md', '.pi/agent/AGENTS.md']) {
    assert.match(await readFile(path.join(home, f), 'utf8'), new RegExp('`' + root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '` 是上下文层'));
  }
  const base = await readFile(path.join(repo, 'docs/InfoHub使用与接入.md'), 'utf8');
  const expected = prefix + renderResident(base, ENTRY, root).trimEnd() + suffix;
  for (const file of instructions) assert.equal(await readFile(file, 'utf8'), expected);
  for (const f of ['.config/opencode/AGENTS.md', '.config/opencode/skills', '.gemini/skills']) {
    assert.equal(existsSync(path.join(home, f)), false, f);
  }
  const installed = path.join(packagedSkill, 'node_modules');
  assert.equal(JSON.parse(await readFile(path.join(installed, 'skill-required/package.json'), 'utf8')).version, '1.0.0');
  assert.equal(existsSync(path.join(installed, 'skill-optional')), false);
  const skillDirectories = ['.codex/skills', '.pi/agent/skills', '.gemini/config/skills', '.dsh/skills', '.zcode/skills']
    .map(directory => path.join(home, directory));
  for (const dir of [...skillDirectories, path.join(openCode, 'skills')]) {
    assert.equal(await realpath(path.join(dir, 'packaged-skill')), await realpath(packagedSkill));
    assert.equal(await realpath(path.join(dir, 'infohub')), await realpath(path.join(repo, 'skill')));
  }
  assert.equal(existsSync(path.join(home, '.claude')), false, 'do not create an absent harness');
  const config = JSON.parse(await readFile(path.join(home, '.config/infohub/config.json'), 'utf8'));
  assert.equal(Object.hasOwn(config.runtime, 'path'), false);
  assert.equal(config.runtime.node, path.join(shims, process.platform === 'win32' ? 'node.exe' : 'node'));
  const { bin } = commandLocation(home, process.platform, appData);
  assert.equal(existsSync(path.join(oldPrefix, process.platform === 'win32' ? 'infohub.cmd' : 'bin/infohub')), false);
  await rm(oldPrefix, { recursive: true, force: true });
  // Simulate a version-manager upgrade removing the previous Node directory.
  // The caller now supplies a different Node bin; no package reinstallation.
  const cleanEnv = process.platform === 'win32'
    ? { USERPROFILE: home, APPDATA: appData, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT, PATH: [bin, nextNodeBin, path.join(process.env.SystemRoot, 'System32'), path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0')].join(path.delimiter) }
    : { HOME: home, PATH: [bin, nextNodeBin, '/usr/bin', '/bin'].join(path.delimiter) };
  const command = process.platform === 'win32' ? 'powershell.exe' : 'infohub';
  const args = process.platform === 'win32' ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'infohub help'] : ['help'];
  const help = spawnSync(command, args, { env: cleanEnv, encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /brief/, `global command produced no help: ${help.stderr}`);
  assert.equal(existsSync(path.join(home, '.codex/skills/infohub/infohub')), false);
});
