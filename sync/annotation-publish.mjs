// Annotations written on the web reach main at once instead of waiting for the idle
// commit. The Web service only queues a request in the clone's sync directory; the
// background sync, which holds the push credentials, publishes it as a commit on top
// of remote main that adds or removes that single file. The clone's working tree and
// HEAD are untouched and receive the commit by the usual fast-forward.
import { readdir, rm, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { git, value, json, save, REMOTE_PREFIX } from './git.mjs';
import { validateCommit } from './validate.mjs';
import { annotationPath } from '../core/annotations.mjs';

const OUTBOX = 'annotation-outbox', RESULTS = 'annotation-results';
const syncHome = root => path.join(root, '.git', 'infohub-sync');

// request: { op: 'create', id, author, text } | { op: 'delete', id, author }
export async function requestPublish(root, request) {
  const requestId = randomUUID();
  await save(path.join(syncHome(root), OUTBOX, `${requestId}.json`), request);
  return requestId;
}

// Resolves to { ok, commit } or { ok: false, code, message }; null when the sync has
// not handled the request in time (it stays queued and is published later).
export async function awaitPublish(root, requestId, timeoutMs) {
  const file = path.join(syncHome(root), RESULTS, `${requestId}.json`), deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await json(file);
    if (result) { await rm(file); return result; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return null;
}

async function fetchMain(ctx) {
  await git(ctx, ['fetch', '--no-write-fetch-head', '--no-tags', 'origin', `+refs/heads/main:${REMOTE_PREFIX}main`]);
  return value(ctx, ['rev-parse', '--verify', `${REMOTE_PREFIX}main`]);
}

async function publishOne(ctx, id, request) {
  const file = annotationPath(request.id);
  let base = await fetchMain(ctx);
  for (let attempt = 0; ; attempt++) {
    const present = (await git(ctx, ['ls-tree', '--name-only', '-z', base, '--', file])).stdout !== '';
    if (request.op === 'delete' && !present) return { ok: true, commit: null };
    const temp = await mkdtemp(path.join(ctx.home, 'annotation-'));
    const env = { GIT_INDEX_FILE: path.join(temp, 'index') };
    let commit;
    try {
      await git(ctx, ['read-tree', base], { env });
      if (request.op === 'create') {
        const blob = await value(ctx, ['hash-object', '-w', '--stdin'], { input: request.text });
        await git(ctx, ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { env });
      } else await git(ctx, ['update-index', '--force-remove', '--', file], { env });
      const tree = await value(ctx, ['write-tree'], { env });
      commit = await value(ctx, ['commit-tree', tree, '-p', base], {
        input: `InfoHub 批注：${request.op === 'create' ? '新增' : '删除'} ${request.id}\n\n来源：网页 ${request.author}\nClone: ${id.id}\n`,
        env: { GIT_AUTHOR_NAME: request.author, GIT_AUTHOR_EMAIL: id.email || `${id.id}@infohub.local`, GIT_COMMITTER_NAME: 'InfoHub Sync', GIT_COMMITTER_EMAIL: 'sync@infohub.local' },
      });
    } finally { await rm(temp, { recursive: true, force: true }); }
    try { await validateCommit(ctx, base, commit, ctx.home); }
    catch (error) { return { ok: false, code: 'ANNOTATION_REJECTED', message: error.message }; }
    const pushed = await git(ctx, ['push', 'origin', `${commit}:refs/heads/main`], { allowFailure: true });
    if (pushed.code === 0) {
      await git(ctx, ['update-ref', `${REMOTE_PREFIX}main`, commit, base]);
      return { ok: true, commit };
    }
    // Only a main that moved meanwhile is worth one more try; other refusals are final.
    const latest = await fetchMain(ctx);
    if (latest === base || attempt) return { ok: false, code: 'PUBLISH_FAILED', message: pushed.stderr.trim() || '推送失败' };
    base = latest;
  }
}

export async function publishPending(ctx, id) {
  const outbox = path.join(ctx.home, OUTBOX);
  let names;
  try { names = (await readdir(outbox)).filter(name => name.endsWith('.json')).sort(); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const name of names) {
    const request = await json(path.join(outbox, name));
    let result;
    try { result = await publishOne(ctx, id, request); }
    catch (error) { if (ctx.signal?.aborted) throw error; result = { ok: false, code: 'PUBLISH_FAILED', message: error.message }; }
    await save(path.join(ctx.home, RESULTS, name), result);
    await rm(path.join(outbox, name));
  }
}
