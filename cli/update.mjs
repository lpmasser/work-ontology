import { git, value, isAncestor } from '../sync/git.mjs';

export async function updateTool(root) {
  const head = await value(root, ['rev-parse', 'HEAD']);
  const skip = reason => {
    console.error(`InfoHub 工具更新已跳过（当前版本 ${head.slice(0, 12)}）：${reason.replace(/\s+/g, ' ')}`);
    return false;
  };
  if (await value(root, ['branch', '--show-current']) !== 'main') return skip('当前分支不在 main');
  if (await value(root, ['status', '--porcelain', '--untracked-files=all'])) return skip('工具目录有未提交改动');

  try {
    await git(root, ['fetch', '--no-tags', 'origin', 'main'], { timeoutMs: 10000 });
  } catch (error) {
    return skip(`拉取 origin/main 失败：${error.message}`);
  }

  const remote = await value(root, ['rev-parse', 'FETCH_HEAD']);
  if (remote === head) return false;
  if (!await isAncestor(root, head, remote)) return skip('无法快进到 origin/main');
  try {
    await git(root, ['-c', 'merge.autostash=false', 'merge', '--ff-only', '--no-edit', remote]);
  } catch (error) {
    return skip(`无法快进到 origin/main：${error.message}`);
  }
  return true;
}
