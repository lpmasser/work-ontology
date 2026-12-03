import { status } from '../sync/command.mjs';
import { discoverWorkspaces } from './web-workspaces.mjs';

for (const workspace of await discoverWorkspaces(process.env.INFOHUB_WEB_WORKSPACES)) {
  const current = await status(workspace);
  const updated = Date.parse(current.finishedAt || current.startedAt);
  if (!current.running || !(Date.now() - updated <= 120000)) {
    console.error(`InfoHub 同步未运行或两分钟内未更新：${workspace}`);
    process.exitCode = 1;
  }
}
