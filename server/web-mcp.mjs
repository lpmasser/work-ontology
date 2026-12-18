import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { inspectMarkdown } from '../core/annotations.mjs';
import { validateModel, buildIndex, linkedWorkProgress } from '../core/engine.js';
import { queryFind, queryGet, queryAround } from '../core/query.mjs';
import { MODEL_PATH } from '../core/vault.mjs';
import { json } from '../sync/git.mjs';
import { Files, HttpError } from './web-files.mjs';
import { discoverWorkspaces } from './web-workspaces.mjs';

const MAX_MCP_BODY = 64 * 1024;
const MAX_VAULT_FILE = 32 * 1024 * 1024;
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SHA256_HEX = /^[a-f0-9]{64}$/;

const TOOLS = [
  {
    name: 'infohub_find',
    description: '在允许范围内按关键字、对象类型、项目或属性条件查找 InfoHub 对象（语义与 infohub find 一致）。至少提供一个过滤条件。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '按标题和正文关键字过滤（不区分大小写）' },
        type: { type: 'string', description: '对象类型，如 project、capability、standard、version、requirement' },
        project: { type: 'string', description: '项目 ID 或标题' },
        where: { type: 'array', items: { type: 'string' }, description: '属性相等过滤条件，每项格式为 字段=值' },
        where_not: { type: 'array', items: { type: 'string' }, description: '属性排除过滤条件，每项格式为 字段=值' },
        has: { type: 'array', items: { type: 'string' }, description: '要求非空的字段名列表' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'infohub_get',
    description: '按对象 ID 或库内 Markdown 路径获取允许范围内的 InfoHub 对象元数据和正文（需求已去掉“来源”节）。需求对象（find、around 返回的同样）附 linked_work_progress：为这条需求服务的工作（含已归档）按进度的计数，如 {"实施中": 1, "已交付": 2}；没有关联工作时为 {}，不代表未开工。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '对象 ID（如 requirement-47960249）或库内 Markdown 相对路径' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'infohub_around',
    description: '从允许范围内的一个或多个对象出发，按本体关系展开关联对象（默认不含 archive/ 下的已归档需求，传 include_archived 为 true 时包含）。',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: '一个或多个起点对象 ID 或库内 Markdown 相对路径',
        },
        relation: { type: 'string', description: '可选：限定关系名（如 belongs_to、depends_on、applies_to、targets、based_on）' },
        direction: { type: 'string', enum: ['outgoing', 'incoming'], description: '可选：outgoing（出边）或 incoming（入边），默认双向' },
        include_archived: { type: 'boolean', description: '可选：是否包含 archive/ 下的已归档需求，默认 false' },
      },
      required: ['targets'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function stripSourceSections(body) {
  const lines = body.split(/(?<=\n)/);
  const kept = [];
  let fence = null;
  let skipLevel = null;
  let stripped = false;

  for (const line of lines) {
    const content = line.replace(/\r?\n$/, '');
    if (fence) {
      if (new RegExp(`^ {0,3}${fence.char}{${fence.length},}[ \\t]*$`).test(content)) fence = null;
      if (skipLevel === null) kept.push(line);
      continue;
    }
    const open = /^ {0,3}(`{3,})[^`]*$|^ {0,3}(~{3,})/.exec(content);
    if (open) {
      const marker = open[1] || open[2];
      fence = { char: marker[0], length: marker.length };
      if (skipLevel === null) kept.push(line);
      continue;
    }
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/.exec(content);
    if (heading) {
      const level = heading[1].length;
      const title = (heading[2] || '').trim();
      if (skipLevel !== null && level <= skipLevel) skipLevel = null;
      if (skipLevel === null && title.startsWith('来源')) {
        skipLevel = level;
        stripped = true;
        continue;
      }
    }
    if (skipLevel === null) kept.push(line);
  }

  if (!stripped) return body;
  while (kept.length && /^[ \t]*\r?\n?$/.test(kept[kept.length - 1])) kept.pop();
  return kept.join('');
}

function validateConfig(mcpConfig, shared) {
  if (!shared) throw new Error('MCP 只支持共享库（shared: true）');
  if (!isPlainObject(mcpConfig) || !Array.isArray(mcpConfig.tokens) || !mcpConfig.tokens.length) {
    throw new Error('mcp 配置需要非空 tokens 数组');
  }
  const seen = new Set();
  return mcpConfig.tokens.map(entry => {
    if (!isPlainObject(entry) || typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new Error('每个 MCP 令牌需要非空 name');
    }
    if (typeof entry.tokenHash !== 'string' || !SHA256_HEX.test(entry.tokenHash)) {
      throw new Error(`MCP 令牌 ${entry.name} 的 tokenHash 必须是 64 位小写 SHA-256 十六进制字符串`);
    }
    if (seen.has(entry.tokenHash)) throw new Error(`MCP 令牌哈希重复：${entry.name}`);
    seen.add(entry.tokenHash);
    const scope = entry.scope;
    if (!isPlainObject(scope) || typeof scope.projectId !== 'string' || !scope.projectId.trim()
      || !Array.isArray(scope.types) || !scope.types.length
      || scope.types.some(type => typeof type !== 'string' || !type.trim())) {
      throw new Error(`MCP 令牌 ${entry.name} 的 scope 需要非空 projectId 和 types 数组`);
    }
    return {
      name: entry.name.trim(),
      hash: Buffer.from(entry.tokenHash, 'hex'),
      scope: { projectId: scope.projectId.trim(), types: new Set(scope.types) },
    };
  });
}

async function latestMain(workspaceRoot) {
  let chosen = null;
  for (const directory of await discoverWorkspaces(workspaceRoot)) {
    const files = new Files(directory);
    let selected;
    try { selected = await files.source('main'); }
    catch (error) { if (error.status === 404) continue; throw error; }
    const state = await json(path.join(directory, '.git/infohub-sync/state.json'), {});
    const fetchedAt = typeof state?.lastFetch === 'string' ? state.lastFetch : '';
    if (!chosen || fetchedAt > chosen.fetchedAt) chosen = { files, selected, fetchedAt };
  }
  if (!chosen) throw new HttpError(503, 'SOURCE_UNAVAILABLE', '共享库尚未同步到可用的 main 提交');
  return chosen;
}

async function loadScopedVault(workspaceRoot, scope) {
  const { files, selected } = await latestMain(workspaceRoot);
  let modelBytes;
  try { modelBytes = await files.read(selected, MODEL_PATH); }
  catch (error) {
    if (error.status === 404) throw new HttpError(503, 'SOURCE_UNAVAILABLE', '共享库 main 尚未包含本体模型');
    throw error;
  }
  const model = JSON.parse(modelBytes.toString('utf8'));
  validateModel(model);

  const folders = model.folders.map(folder => `${folder}/`);
  const notes = [];
  const documentIssues = [];
  for await (const file of files.contents(selected, MAX_VAULT_FILE, '.md')) {
    if (!file.bytes || !folders.some(prefix => file.path.startsWith(prefix))) continue;
    const parsed = inspectMarkdown(file.bytes.toString('utf8'), file.path);
    documentIssues.push(...parsed.issues);
    if (parsed.frontmatter !== null) {
      notes.push({ path: file.path, frontmatter: parsed.frontmatter, body: parsed.body });
    }
  }

  const index = buildIndex(notes, model);
  index.issues.push(...documentIssues);

  const inScope = object => scope.types.has(object.type)
    && !object.path.startsWith('ontology/')
    && object.path !== model.rulesPath
    && (object.type === 'project' ? object.id === scope.projectId : object.frontmatter.project_id === scope.projectId);

  const workProgress = linkedWorkProgress(index);
  const objects = new Map();
  const byPath = new Map();
  for (const [id, object] of index.objects) {
    if (!inScope(object)) continue;
    const scoped = object.type === 'requirement'
      ? { ...object, linked_work_progress: workProgress.get(id) ?? {} }
      : object;
    objects.set(id, scoped);
    byPath.set(object.path, scoped);
  }
  const edges = index.edges.filter(edge => objects.has(edge.source) && objects.has(edge.target));
  const issues = index.issues.filter(issue => byPath.has(issue.path));
  const scopedNotes = [];
  for (const note of notes) {
    const object = byPath.get(note.path);
    if (!object) continue;
    scopedNotes.push(object.type === 'requirement' ? { ...note, body: stripSourceSections(note.body) } : note);
  }

  return { model, index: { objects, edges, issues, annotations: [] }, notes: scopedNotes };
}

function stringList(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`${field} 必须是字符串数组`);
  }
  return value;
}

function checkKeys(args, allowed) {
  const unknown = Object.keys(args).filter(key => !allowed.includes(key));
  if (unknown.length) throw new Error(`未知参数: ${unknown.join(', ')}`);
}

function runTool(name, args, vault, scope, origin) {
  if (!isPlainObject(args)) throw new Error('arguments 必须是 JSON 对象');
  if (name === 'infohub_find') {
    checkKeys(args, ['text', 'type', 'project', 'where', 'where_not', 'has']);
    const cliArgs = [];
    if (args.type !== undefined) {
      if (typeof args.type !== 'string') throw new Error('type 必须是字符串');
      cliArgs.push('--type', args.type);
    }
    if (args.project !== undefined) {
      if (typeof args.project !== 'string') throw new Error('project 必须是字符串');
      cliArgs.push('--project', args.project);
    }
    for (const item of stringList(args.where, 'where')) cliArgs.push('--where', item);
    for (const item of stringList(args.where_not, 'where_not')) cliArgs.push('--where-not', item);
    for (const item of stringList(args.has, 'has')) cliArgs.push('--has', item);
    if (args.text !== undefined) {
      if (typeof args.text !== 'string') throw new Error('text 必须是字符串');
      if (args.text) cliArgs.push(args.text);
    }
    return queryFind(vault, cliArgs, { webUrl: origin }).snapshot;
  }
  if (name === 'infohub_get') {
    checkKeys(args, ['target']);
    if (typeof args.target !== 'string' || !args.target) throw new Error('target 必须是非空字符串');
    const result = queryGet(vault, args.target, { webUrl: origin });
    const body = vault.notes.find(note => note.path === result.object.path).body;
    return { version: result.version, object: result.object, body, issues: result.issues };
  }
  if (name === 'infohub_around') {
    checkKeys(args, ['targets', 'relation', 'direction', 'include_archived']);
    const targets = stringList(args.targets, 'targets');
    if (!targets.length) throw new Error('targets 必须是非空字符串数组');
    const cliArgs = [...targets];
    if (args.relation !== undefined) {
      if (typeof args.relation !== 'string') throw new Error('relation 必须是字符串');
      cliArgs.push('--relation', args.relation);
    }
    if (args.direction !== undefined) {
      if (typeof args.direction !== 'string') throw new Error('direction 必须是字符串');
      cliArgs.push('--direction', args.direction);
    }
    if (args.include_archived !== undefined) {
      if (typeof args.include_archived !== 'boolean') throw new Error('include_archived 必须是布尔值');
      if (args.include_archived) cliArgs.push('--include-archived');
    }
    const result = queryAround(vault, cliArgs, { webUrl: origin });
    return {
      version: result.version,
      from: result.from,
      groups: result.groups.filter(group => scope.types.has(group.type)),
      issues: result.issues,
    };
  }
  return null;
}

async function readJsonBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_MCP_BODY) throw new HttpError(413, 'BODY_TOO_LARGE', '请求体过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(value));
}

export function createMcpHandler(mcpConfig, { shared, workspaceRoot, origin }) {
  const tokens = validateConfig(mcpConfig, shared);
  const toolNames = new Set(TOOLS.map(tool => tool.name));

  function authenticate(req) {
    const match = /^Bearer (\S+)$/i.exec(req.headers.authorization || '');
    if (!match) return null;
    const digest = createHash('sha256').update(match[1]).digest();
    let matched = null;
    for (const entry of tokens) {
      if (timingSafeEqual(digest, entry.hash)) matched = entry;
    }
    return matched;
  }

  return {
    async handle(req, res) {
      const principal = authenticate(req);
      if (!principal) {
        sendJson(res, 401, { version: 1, error: { code: 'UNAUTHENTICATED', message: '无效或缺少 MCP 访问令牌' } }, { 'WWW-Authenticate': 'Bearer' });
        return;
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { version: 1, error: { code: 'METHOD_NOT_ALLOWED', message: 'MCP 入口仅支持 POST' } }, { Allow: 'POST' });
        return;
      }
      let message;
      try { message = await readJsonBody(req); }
      catch (error) {
        if (error instanceof HttpError) throw error;
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      if (!isPlainObject(message) || message.jsonrpc !== '2.0') {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
        return;
      }
      // Notifications and client responses require 202 Accepted with an empty body per Streamable HTTP.
      const hasId = Object.hasOwn(message, 'id') && message.id !== undefined;
      if (!hasId || typeof message.method !== 'string') {
        if (typeof message.method !== 'string' && !hasId) {
          sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
          return;
        }
        res.writeHead(202);
        res.end();
        return;
      }

      const { id, method, params } = message;
      if (method === 'initialize') {
        const requested = isPlainObject(params) ? params.protocolVersion : undefined;
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'infohub', version: '1.0.0' },
          },
        });
        return;
      }
      if (method === 'ping') {
        sendJson(res, 200, { jsonrpc: '2.0', id, result: {} });
        return;
      }
      if (method === 'tools/list') {
        sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;
      }
      if (method === 'tools/call') {
        if (!isPlainObject(params) || typeof params.name !== 'string') {
          sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32602, message: '缺少工具名' } });
          return;
        }
        if (!toolNames.has(params.name)) {
          sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32602, message: `未知工具: ${params.name}` } });
          return;
        }
        let vault;
        try { vault = await loadScopedVault(workspaceRoot, principal.scope); }
        catch (error) {
          if (error instanceof HttpError) {
            sendJson(res, error.status, { jsonrpc: '2.0', id, error: { code: -32603, message: error.message } });
            return;
          }
          throw error;
        }
        try {
          const payload = runTool(params.name, params.arguments ?? {}, vault, principal.scope, origin);
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
          });
        } catch (error) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            result: { isError: true, content: [{ type: 'text', text: error.message }] },
          });
        }
        return;
      }
      sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    },
  };
}
