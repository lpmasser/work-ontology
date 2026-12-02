import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { exists, git, json, save } from '../../sync/git.mjs';
import { hashPassword, validUsername } from '../web-auth.mjs';

const [command, username, displayName, ...extra] = process.argv.slice(2);
const adding = command === 'add-user', removing = command === 'remove-user';
if ((!adding && !removing) || !validUsername(username) || extra.length
  || (adding && (!displayName?.trim() || /[<>\r\n\0]/.test(displayName)))
  || (removing && displayName !== undefined)) {
  throw new Error('用法：account.sh add-user <用户名> <显示名> 或 account.sh remove-user <用户名>');
}

const file = process.env.INFOHUB_WEB_CONFIG;
const config = await json(file);
const user = config.users.find(entry => entry.username === username);
if (removing) {
  if (!user) throw new Error(`账号 ${username} 不存在`);
  if (config.users.length === 1) throw new Error('Web 服务需要至少一个账号，请先添加接替账号');
  config.users = config.users.filter(entry => entry.username !== username);
  await save(file, config);
} else {
  if (user) throw new Error(`账号 ${username} 已存在`);
  const workspace = path.join('/workspaces', username);
  if (!await exists(workspace)) {
    await mkdir(workspace);
    await git(workspace, ['init', '--initial-branch=main']);
    await git(workspace, ['remote', 'add', 'origin', 'git@git.uino.com:uino_zhangyitian/infohub.git']);
    await git(workspace, ['config', 'infohub.shared', 'true']);
    await git(workspace, ['config', 'user.email', 'sync@infohub.local']);
  }
  await git(workspace, ['config', '--', 'user.name', displayName]);
  const syncFile = path.join(workspace, '.git/infohub-sync/config.json');
  const sync = await json(syncFile, {});
  await save(syncFile, { ...sync, workspaceLock: true, identity: { user: displayName, machine: '网页/128' } });
  const password = randomBytes(18).toString('base64url');
  config.users.push({ username, workspace, passwordHash: await hashPassword(password) });
  await save(file, config);
  console.log(`账号 ${username} 的初始口令 ${password}`);
}
