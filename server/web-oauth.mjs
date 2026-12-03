import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { validUsername } from './web-auth.mjs';
import { HttpError } from './web-files.mjs';

const providers = {
  gitlab: { label: 'GitLab', authorize: '/oauth/authorize', token: '/oauth/token', user: '/api/v4/user', scope: 'read_api' },
  gitea: { label: 'Gitea', authorize: '/login/oauth/authorize', token: '/login/oauth/access_token', user: '/api/v1/user', scope: 'read:user read:repository' },
};
const stateAge = 600;

function validOrigin(value) {
  const url = new URL(value);
  return url.origin === value && ['http:', 'https:'].includes(url.protocol);
}

export class PlatformLogin {
  static async open(settings, origin) {
    const { provider, browserOrigin, apiOrigin = browserOrigin, project, credentialsFile } = settings;
    if (!Object.hasOwn(providers, provider) || !validOrigin(browserOrigin) || !validOrigin(apiOrigin)
      || !(provider === 'gitlab' ? Number.isSafeInteger(project) && project > 0 : /^[\w.-]+\/[\w.-]+$/.test(project))) {
      throw new Error('OAuth 平台配置无效');
    }
    const credentials = JSON.parse(await readFile(credentialsFile, 'utf8'));
    if (typeof credentials.clientId !== 'string' || !credentials.clientId || typeof credentials.clientSecret !== 'string' || !credentials.clientSecret) {
      throw new Error('OAuth 应用凭据文件无效');
    }
    return new PlatformLogin(provider, browserOrigin, apiOrigin, project, origin, credentials);
  }

  constructor(provider, browserOrigin, apiOrigin, project, origin, credentials) {
    Object.assign(this, { provider, browserOrigin, apiOrigin, project, origin, credentials, pending: new Map() });
    this.settings = providers[provider];
    this.callback = origin + '/api/auth/callback';
  }

  discovery() { return { version: 1, provider: this.provider, label: this.settings.label }; }

  stateCookie(state, age) {
    return `infohub_oauth_state=${state}; Path=/api/auth/callback; HttpOnly; SameSite=Lax; Max-Age=${age}${this.origin.startsWith('https:') ? '; Secure' : ''}`;
  }

  start(url, res) {
    const requested = url.searchParams.get('return') ?? '/';
    const destination = new URL(requested, this.origin);
    if (!requested.startsWith('/') || destination.origin !== this.origin || destination.pathname.startsWith('/api/auth')) {
      throw new HttpError(400, 'INVALID_RETURN', '登录返回地址必须是本站路径');
    }
    const now = Date.now();
    for (const [key, attempt] of this.pending) if (attempt.expires <= now) this.pending.delete(key);
    const popup = url.searchParams.get('popup') === '1';
    const state = randomBytes(32).toString('hex') + (popup ? '.p' : '');
    this.pending.set(state, { destination: destination.href.slice(this.origin.length), expires: now + stateAge * 1000 });
    const authorize = new URL(this.settings.authorize, this.browserOrigin);
    authorize.search = new URLSearchParams({
      client_id: this.credentials.clientId, redirect_uri: this.callback, response_type: 'code', scope: this.settings.scope, state,
    });
    res.writeHead(302, { Location: authorize.href, 'Set-Cookie': this.stateCookie(state, stateAge) });
    res.end();
  }

  attempt(req, url) {
    const state = /(?:^|;\s*)infohub_oauth_state=([a-f0-9]{64}(?:\.p)?)(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (!state || state !== url.searchParams.get('state')) return null;
    const pending = this.pending.get(state);
    this.pending.delete(state);
    return pending && pending.expires > Date.now() ? pending : null;
  }

  request(route, options) {
    return fetch(this.apiOrigin + route, { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) });
  }

  async account(code) {
    const exchanged = await this.request(this.settings.token, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: this.credentials.clientId, client_secret: this.credentials.clientSecret,
        grant_type: 'authorization_code', redirect_uri: this.callback, code,
      }),
    });
    if (!exchanged.ok) throw new Error(`OAuth 交换失败（HTTP ${exchanged.status}）`);
    const { access_token: token } = await exchanged.json();
    if (typeof token !== 'string' || !token) throw new Error('OAuth 令牌响应无效');
    const headers = { Authorization: `Bearer ${token}` };
    const current = await this.request(this.settings.user, { headers });
    if (!current.ok) throw new Error(`OAuth 身份查询失败（HTTP ${current.status}）`);
    const profile = await current.json(), gitlab = this.provider === 'gitlab';
    const username = gitlab ? profile.username : profile.login;
    const email = profile.commit_email || profile.email;
    const name = (gitlab ? profile.name : profile.full_name) || username;
    if (!Number.isSafeInteger(profile.id) || profile.id <= 0 || !validUsername(username)
      || typeof name !== 'string' || !name.trim() || /[<>\r\n\0]/.test(name)
      || typeof email !== 'string' || !/^[^<>\s\0]+@[^<>\s\0]+$/.test(email)) {
      throw new Error('OAuth 用户响应无效');
    }
    const route = gitlab ? `/api/v4/projects/${this.project}/members/all/${profile.id}` : '/api/v1/repos/' + this.project;
    const access = await this.request(route, { headers });
    if ([403, 404].includes(access.status)) return null;
    if (!access.ok) throw new Error(`OAuth 仓库权限查询失败（HTTP ${access.status}）`);
    const permissions = await access.json();
    if (gitlab ? permissions.id !== profile.id || !Number.isInteger(permissions.access_level) : typeof permissions.permissions?.push !== 'boolean') {
      throw new Error('OAuth 仓库权限响应无效');
    }
    const canPush = gitlab ? permissions.access_level >= 30 : permissions.permissions.push;
    return canPush ? { id: profile.id, username, name, email } : null;
  }

  respond(res, url, attempt, error, session) {
    const cookies = [this.stateCookie('', 0)];
    if (session) cookies.push(session);
    const headers = { 'Set-Cookie': cookies, 'Referrer-Policy': 'no-referrer' };
    const popup = /^[a-f0-9]{64}\.p$/.test(url.searchParams.get('state'));
    if (!popup) {
      res.writeHead(302, { ...headers, Location: error ? `/?authError=${error}` : attempt.destination });
      res.end();
      return;
    }
    const result = error ? { type: 'infohub-auth', ok: false, error } : { type: 'infohub-auth', ok: true };
    const script = `window.opener?.postMessage(${JSON.stringify(result)}, ${JSON.stringify(this.origin)}); window.close();`;
    const hash = createHash('sha256').update(script).digest('base64');
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${hash}'` });
    res.end(`<!doctype html><meta charset="utf-8"><title>InfoHub</title><script>${script}</script>`);
  }
}
