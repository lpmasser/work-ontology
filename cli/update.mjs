import { git, value, isAncestor } from '../sync/git.mjs';

export async function updateTool(root) {
  if (await value(root, ['branch', '--show-current']) !== 'main') {
    throw new Error(`InfoHub 工具更新已停止：${root} 当前不在 main`);
  }
  if (await value(root, ['status', '--porcelain', '--untracked-files=all'])) {
    throw new Error(`InfoHub 工具更新已停止：${root} 有未提交改动`);
  }

  await git(root, ['fetch', '--no-tags', 'origin', 'main'], { timeoutMs: 10000 });
  const head = await value(root, ['rev-parse', 'HEAD']);
  const remote = await value(root, ['rev-parse', 'FETCH_HEAD']);
  if (remote === head) return false;
  if (!await isAncestor(root, head, remote)) {
    throw new Error(`InfoHub 工具更新已停止：${root} 的 main 无法快进到 origin/main`);
  }
  await git(root, ['-c', 'merge.autostash=false', 'merge', '--ff-only', '--no-edit', remote]);
  return true;
}
