import { readFile } from 'node:fs/promises';
import { runSync } from '../../sync/command.mjs';

const { users } = JSON.parse(await readFile(process.env.INFOHUB_WEB_CONFIG, 'utf8'));
const abort = new AbortController();
const stop = () => abort.abort();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

const loops = users.map(({ workspace }) => runSync(workspace, { signal: abort.signal }));
try { await Promise.all(loops); }
finally {
  stop();
  await Promise.allSettled(loops);
}
