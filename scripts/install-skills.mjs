import { existsSync } from 'node:fs';
import { lstat, readlink, readdir, mkdir, symlink, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { npm } from './npm.mjs';

const SKILL_TARGETS = [
  ['.codex', '.codex/skills'], ['.claude', '.claude/skills'],
  ['.config/opencode', '.config/opencode/skills'], ['.gemini', '.gemini/config/skills'],
  ['.dsh', '.dsh/skills'], ['.pi/agent', '.pi/agent/skills'], ['.zcode', '.zcode/skills'],
];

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
          await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir');
          console.log(`已更新 InfoHub 工具源码链接: ${target} -> ${source}`); return;
        }
      }
      throw new Error(`目标已存在且指向其他路径 (${resolved})，中止: ${target}`);
    }
    throw new Error(`目标已存在且不是符号链接，中止: ${target}`);
  }

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(source, target, linkType);
  console.log(`已创建链接: ${target} -> ${source}`);
}

export async function installSkills(toolRoot, userHome, personalRoot, { installDependencies = false } = {}) {
  const targets = SKILL_TARGETS.filter(([harness]) => existsSync(path.join(userHome, harness)));
  if (!targets.length) return;
  const skills = [['infohub', path.join(toolRoot, 'skill')]];
  if (personalRoot) {
    const directory = path.join(personalRoot, 'skills');
    if (existsSync(directory)) {
      for (const entry of await readdir(directory)) {
        if (entry.startsWith('.') || entry === 'infohub') continue;
        const source = path.join(directory, entry);
        if (existsSync(path.join(source, 'SKILL.md'))) skills.push([entry, source]);
      }
    }
  }
  for (const [name, source] of skills) {
    if (installDependencies && existsSync(path.join(source, 'package-lock.json'))) {
      npm(['ci', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund'], { cwd: source, stdio: 'inherit' });
    }
    for (const [, directory] of targets) await linkSkill(source, path.join(userHome, directory, name));
  }
}
