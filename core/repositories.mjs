import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { normalizeWebUrl } from './links.mjs';

export function repositoryConfig(config) {
  const { repositories } = config;
  if (!Array.isArray(repositories) || !repositories.length) {
    throw new Error('请在 InfoHub 配置文件中填写 repositories 列表');
  }
  const roots = new Set();
  let hasPersonal = false;
  return repositories.map(entry => {
    if (!entry || typeof entry.root !== 'string' || !path.isAbsolute(entry.root)
      || typeof entry.repository !== 'string' || !entry.repository.trim()) {
      throw new Error('repositories 每项需包含绝对路径 root 和 Git 地址 repository');
    }
    if (entry.personal !== undefined && typeof entry.personal !== 'boolean') {
      throw new Error('repositories 的 personal 必须是布尔值');
    }
    if (entry.personal && hasPersonal) throw new Error('至多可指定一个个人库');
    hasPersonal ||= Boolean(entry.personal);
    const root = path.resolve(entry.root);
    if (roots.has(root)) throw new Error(`重复的库目录: ${root}`);
    roots.add(root);
    return { root, repository: entry.repository, webUrl: normalizeWebUrl(entry.webUrl), personal: Boolean(entry.personal) };
  });
}

export async function resolveRepositories(repositories) {
  const resolved = await Promise.all(repositories.map(async entry => ({ ...entry, root: await realpath(entry.root) })));
  if (new Set(resolved.map(({ root }) => root)).size !== resolved.length) {
    throw new Error('repositories 中的库目录指向同一个 Git 副本');
  }
  return resolved;
}

export function repositoryForPath(repositories, absolute) {
  let found;
  for (const entry of repositories) {
    const relative = path.relative(entry.root, absolute);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    if (!found || entry.root.length > found.root.length) found = entry;
  }
  return found;
}
