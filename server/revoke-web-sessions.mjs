import { readFile } from 'node:fs/promises';
import { Sessions, validUsername } from './web-auth.mjs';

const [username, ...extra] = process.argv.slice(2);
if (!validUsername(username) || extra.length) throw new Error('用法：node server/revoke-web-sessions.mjs <平台用户名>');
const { sessionDir } = JSON.parse(await readFile(process.env.INFOHUB_WEB_CONFIG, 'utf8'));
const count = await new Sessions(sessionDir).revoke(username);
console.log(`已清除 ${username} 的 ${count} 个网页会话`);
