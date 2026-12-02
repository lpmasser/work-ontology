import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { MODEL_PATH } from '../core/vault.mjs';

export function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=15',
  } }).trim();
}
export function checkAccess(url) {
  try { git(['ls-remote', '--exit-code', url, 'HEAD']); }
  catch (e) { throw new Error(`无法读取 ${url}。请检查网络、Git 凭据及仓库权限，然后重跑安装。\n${String(e.stderr || e.message).trim()}`); }
}
export async function ensureInfoHub(root, url) {
  checkAccess(url);
  if (!existsSync(root)) {
    await mkdir(path.dirname(root), { recursive: true });
    git(['clone', '--', url, root]);
    console.log(`已克隆 InfoHub：${root}`);
  }
  if (!existsSync(path.join(root, '.git')) || !existsSync(path.join(root, MODEL_PATH))) {
    throw new Error(`不是 InfoHub Git 副本：${root}`);
  }
  if (git(['config', '--get', 'remote.origin.url'], root) !== url) {
    throw new Error(`InfoHub 配置的 repository 与本地 Git origin 不同：${root}`);
  }
  console.log(`使用 InfoHub：${root}`);
}
