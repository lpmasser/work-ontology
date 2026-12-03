import { setTimeout } from 'node:timers/promises';
import { runSync } from '../sync/command.mjs';
import { discoverWorkspaces } from './web-workspaces.mjs';

export async function runWebSync(root, abort, intervalMs = 2000) {
  const { signal } = abort;
  const loops = new Map();
  try {
    while (!signal.aborted) {
      for (const workspace of await discoverWorkspaces(root)) {
        if (!loops.has(workspace)) {
          const loop = runSync(workspace, { signal }).catch(error => abort.abort(error));
          loops.set(workspace, loop);
        }
      }
      // Discovery is periodic so it works on both host mounts and native directories.
      if (!signal.aborted) {
        try { await setTimeout(intervalMs, undefined, { signal }); }
        catch (error) { if (error.name !== 'AbortError') throw error; }
      }
    }
    if (signal.reason instanceof Error && signal.reason.name !== 'AbortError') throw signal.reason;
  } finally {
    abort.abort();
    await Promise.all(loops.values());
  }
}

if (process.argv[1] === import.meta.filename) {
  const abort = new AbortController();
  process.on('SIGINT', () => abort.abort());
  process.on('SIGTERM', () => abort.abort());
  await runWebSync(process.env.INFOHUB_WEB_WORKSPACES, abort);
}
