import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { git } from './git.mjs';
import { extract } from 'tar';
import { validateTree, needsValidation } from '../core/validation.mjs';

// Validate the immutable candidate exported exactly as it will be on the server,
// not a live worktree which can change while checks run. Compare against remote
// main so unpublished Agent commits are included in the server's changed set.
export async function withCommitTree(root, commit, tempParent, action) {
  const temp = await mkdtemp(path.join(tempParent, 'validate-'));
  try {
    const tree = path.join(temp, 'tree'), archive = path.join(temp, 'tree.tar');
    await mkdir(tree);
    await git(root, ['archive', '--format=tar', `--output=${archive}`, commit]);
    await extract({ file: archive, cwd: tree, strict: true });
    return await action(tree);
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function validateCommit(root, base, commit, tempParent) {
  const args = /^0+$/.test(base) ? ['ls-tree', '-r', '--name-only', '-z', commit]
    : ['diff', '--name-only', '--no-renames', '-z', base, commit];
  const changed = (await git(root, args)).stdout.split('\0').filter(Boolean);
  if (!needsValidation(changed)) return;
  await withCommitTree(root, commit, tempParent, async tree => {
    const issues = await validateTree(tree, changed);
    if (issues.length) throw new Error(issues.map(i => `${i.path}：${i.message}`).join('\n'));
  });
}
