import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadVault, MODEL_PATH } from '../core/vault.mjs';
import { git, value, REMOTE_PREFIX } from './git.mjs';
import { withCommitTree } from './validate.mjs';

export async function modelCopy(sharedRoot) {
  const published = await value(sharedRoot, ['rev-parse', `${REMOTE_PREFIX}main`]);
  const commit = await value(sharedRoot, ['log', '-1', '--format=%H', published, '--', MODEL_PATH]);
  const model = JSON.parse((await git(sharedRoot, ['show', `${commit}:${MODEL_PATH}`])).stdout);
  return JSON.stringify({
    _infohub: { sourceCommit: commit, generated: '由 infohub 生成，请在共享库维护模型' },
    ...model,
  }, null, 2) + '\n';
}

async function localModel(file) {
  try { return (await readFile(file, 'utf8')).replaceAll('\r\n', '\n'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function checkModelCopy(personalRoot, expected) {
  if (await localModel(path.join(personalRoot, MODEL_PATH)) !== expected) {
    throw new Error(`${MODEL_PATH} 与已拉取的共享 main 模型不一致，请从个人库拉取发布端提交`);
  }
}

export async function publishModelCopy(personalRoot, modelText, { includeStaged = false } = {}) {
  const file = path.join(personalRoot, MODEL_PATH);
  if (await localModel(file) === modelText) return;
  if (await value(personalRoot, ['symbolic-ref', 'HEAD']) !== 'refs/heads/main') {
    throw new Error('请在个人库 main 上发布模型副本');
  }
  if (!includeStaged && await value(personalRoot, ['status', '--porcelain', '--untracked-files=all'])) {
    console.error('个人库有未提交的改动。暂存随模型调整的文件后，运行 infohub model publish 一起提交。');
    return;
  }
  if (includeStaged && await value(personalRoot, ['status', '--porcelain', '--', MODEL_PATH])) {
    throw new Error(`请先撤销在 ${MODEL_PATH} 的改动，模型副本由发布端生成`);
  }
  const candidate = includeStaged ? await value(personalRoot, ['write-tree']) : 'HEAD';
  await withCommitTree(personalRoot, candidate, tmpdir(), async tree => {
    const { index } = await loadVault(tree, { modelText });
    if (index.issues.length) throw new Error(index.issues.map(i => `${i.path}：${i.message}`).join('\n'));
  });
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, modelText, 'utf8');
  await git(personalRoot, ['add', '--', MODEL_PATH]);
  await git(personalRoot, ['commit', '-m', '同步已发布的 InfoHub 模型']);
  console.error('已提交个人库模型副本');
}
