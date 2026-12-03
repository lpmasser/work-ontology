import { lstat, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { exists, git, json, save } from '../sync/git.mjs';
import { validUsername } from './web-auth.mjs';

const syncDirectory = root => path.join(root, '.git/infohub-sync');
const accountFile = root => path.join(syncDirectory(root), 'web-account.json');

export async function discoverWorkspaces(root) {
  const workspaces = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validUsername(entry.name)) continue;
    const directory = path.join(root, entry.name);
    if (await exists(accountFile(directory))) workspaces.push(directory);
  }
  return workspaces;
}

export async function prepareWorkspace(root, identity, { repository, shared, machine }) {
  const workspace = path.join(root, identity.username);
  const existing = await exists(workspace);
  const target = existing ? workspace : await mkdtemp(path.join(root, '.provision-'));
  try {
    let owner;
    if (existing) {
      if (!(await lstat(target)).isDirectory() || !(await lstat(path.join(target, '.git'))).isDirectory()) {
        throw new Error('Web 工作区必须是普通 Git 副本');
      }
      owner = await json(accountFile(target));
      if (owner && owner.id !== identity.id) return false;
    } else {
      await git(target, ['init', '--initial-branch=main']);
      await git(target, ['remote', 'add', 'origin', repository]);
    }
    await git(target, ['config', 'infohub.shared', String(shared)]);
    await git(target, ['config', '--', 'user.name', identity.name]);
    await git(target, ['config', '--', 'user.email', identity.email]);
    const configFile = path.join(syncDirectory(target), 'config.json');
    const current = await json(configFile, {});
    await save(configFile, {
      ...current,
      workspaceLock: true,
      identity: { user: identity.name, email: identity.email, machine },
    });
    if (!owner) await save(accountFile(target), { id: identity.id });
    if (!existing) await rename(target, workspace);
    return true;
  } finally {
    if (!existing) await rm(target, { recursive: true, force: true });
  }
}
