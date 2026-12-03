import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { json, save } from '../sync/git.mjs';

const digest = token => createHash('sha256').update(token).digest('hex');
export const sessionTtl = 180 * 86400;
export const validUsername = name => typeof name === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,254}$/.test(name);

export class Sessions {
  constructor(directory, { ttlSeconds = sessionTtl, secure = true } = {}) {
    this.directory = directory;
    this.ttl = ttlSeconds;
    this.secure = secure;
  }

  open() { return mkdir(this.directory, { recursive: true, mode: 0o700 }); }

  cookie(token, maxAge = this.ttl) {
    return `infohub_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${this.secure ? '; Secure' : ''}`;
  }

  async create(username) {
    const token = randomBytes(32).toString('hex');
    await save(path.join(this.directory, digest(token) + '.json'), { username, expires: Date.now() + this.ttl * 1000 });
    return this.cookie(token);
  }

  file(req) {
    const token = /(?:^|;\s*)infohub_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    return token && path.join(this.directory, digest(token) + '.json');
  }

  get(req) {
    const file = this.file(req);
    if (!file) return null;
    try {
      const session = JSON.parse(readFileSync(file, 'utf8'));
      if (!validUsername(session.username) || !Number.isFinite(session.expires)) throw new Error('会话文件无效');
      return session.expires > Date.now() ? session : null;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async logout(req) {
    await unlink(this.file(req));
    return this.cookie('', 0);
  }

  async revoke(username) {
    let count = 0;
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const file = path.join(this.directory, name);
      if ((await json(file))?.username === username) {
        await unlink(file);
        count++;
      }
    }
    return count;
  }
}
