import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWebServer } from './web.mjs';
import { stripSourceSections } from './web-mcp.mjs';
import { Client } from '../sync/client.mjs';
import { git, save } from '../sync/git.mjs';

const ORIGIN = 'http://10.100.30.128:8099';
const TOKEN = 'mcp-test-secret-token-ontoplato';
const TOKEN_HASH = createHash('sha256').update(TOKEN).digest('hex');

const SHARED_MODEL = {
  folders: ['ontology', 'ontoplato', 'other'],
  primaryKey: 'ontology_id',
  rulesPath: 'ontology/本库对象类与写法.md',
  properties: {
    ontology_id: { type: 'text', required: true },
    ontology_type: { type: 'text', required: true },
    title: { type: 'text', required: true },
  },
  objectTypes: {
    project: { label: '项目', properties: {} },
    capability: {
      label: '系统能力',
      properties: {
        project_id: { type: 'id', required: true },
        depends_on: { type: 'id-list', required: false },
      },
    },
    standard: {
      label: '规范',
      properties: {
        project_id: { type: 'id', required: true },
        applies_to: { type: 'id-list', required: false },
        based_on: { type: 'id-list', required: false },
      },
    },
    method: {
      label: '工作方法',
      properties: {
        project_id: { type: 'id', required: true },
        applies_to: { type: 'id-list', required: false },
      },
    },
    requirement: {
      label: '需求',
      properties: {
        project_id: { type: 'id', required: true },
        status: { type: 'text', required: true, values: ['待澄清', '已明确', '已满足', '搁置', '不做'] },
        destination: { type: 'text', required: false, values: ['进产品', '交付侧定制', '已有能力'] },
        targets: { type: 'id-list', required: false },
      },
    },
    work_item: {
      label: '工作',
      properties: {
        project_id: { type: 'id', required: true },
        progress: { type: 'text', required: true, values: ['未开始', '实施中', '已交付', '已取消'] },
        requirement_ids: { type: 'id-list', required: false },
        targets: { type: 'id-list', required: false },
      },
    },
    version: {
      label: '版本',
      properties: {
        project_id: { type: 'id', required: true },
        version: { type: 'text', required: true },
        state: { type: 'text', required: true, values: ['计划', '开发基线', '已发布', '已停用'] },
      },
    },
    record: {
      label: '事实记录',
      properties: {
        project_id: { type: 'id', required: true },
        observes: { type: 'id-list', required: true, minItems: 1 },
      },
    },
    material: {
      label: '资料',
      properties: {
        project_id: { type: 'id', required: true },
        supports: { type: 'id-list', required: true, minItems: 1 },
      },
    },
  },
  relations: {
    belongs_to: {
      sourceTypes: ['capability', 'standard', 'method', 'requirement', 'work_item', 'version', 'record', 'material'],
      sourceField: 'project_id',
      targetTypes: ['project'],
      targetField: 'ontology_id',
      cardinality: 'many-to-one',
      outgoingLabel: '所属项目',
      incomingLabel: '项目中的对象',
    },
    depends_on: {
      sourceTypes: ['capability'],
      sourceField: 'depends_on',
      targetTypes: ['capability'],
      targetField: 'ontology_id',
      cardinality: 'many-to-many',
      outgoingLabel: '依赖的能力',
      incomingLabel: '被哪些能力依赖',
    },
    targets: {
      sourceTypes: ['requirement', 'work_item'],
      sourceField: 'targets',
      targetTypes: ['project', 'capability', 'standard', 'method', 'version'],
      targetField: 'ontology_id',
      cardinality: 'many-to-many',
      outgoingLabel: '针对的对象',
      incomingLabel: '相关工作',
    },
    serves: {
      sourceTypes: ['work_item'],
      sourceField: 'requirement_ids',
      targetTypes: ['requirement'],
      targetField: 'ontology_id',
      cardinality: 'many-to-many',
      outgoingLabel: '为哪个需求做',
      incomingLabel: '为它做的工作',
    },
    observes: {
      sourceTypes: ['record'],
      sourceField: 'observes',
      targetTypes: ['project', 'capability', 'standard', 'method'],
      targetField: 'ontology_id',
      cardinality: 'many-to-many',
      outgoingLabel: '观察对象',
      incomingLabel: '事实记录',
    },
    supports: {
      sourceTypes: ['material'],
      sourceField: 'supports',
      targetTypes: ['project', 'capability', 'standard', 'method', 'requirement', 'work_item', 'version', 'record'],
      targetField: 'ontology_id',
      cardinality: 'many-to-many',
      outgoingLabel: '支撑的对象',
      incomingLabel: '附属资料',
    },
  },
};

async function mockOAuth(t) {
  const upstream = http.createServer((req, res) => {
    res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  return `http://127.0.0.1:${upstream.address().port}`;
}

async function mcpFixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'infohub-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const remote = path.join(home, 'remote.git');
  const workspaceRoot = path.join(home, 'workspaces');
  const sessionDir = path.join(home, 'sessions');
  const staticDir = path.join(home, 'static');
  const alice = path.join(workspaceRoot, 'alice');
  const peer = path.join(home, 'peer');

  await git(home, ['init', '--bare', '--initial-branch=main', remote]);
  await git(home, ['clone', remote, alice]);
  await git(alice, ['config', 'user.name', 'Alice']);
  await git(alice, ['config', 'user.email', 'alice@test.local']);
  await git(alice, ['config', 'core.autocrlf', 'false']);

  const files = {
    'ontology/ontology.json': JSON.stringify(SHARED_MODEL, null, 2),
    'ontology/本库对象类与写法.md': [
      '---',
      'ontology_id: standard-20438998',
      'ontology_type: standard',
      'title: 本库对象类与写法',
      'project_id: project-53697029',
      '---',
      '# 本库对象类与写法',
      '规则秘密关键字 RULE_SECRET_DO_NOT_LEAK',
      '',
    ].join('\n'),
    'ontoplato/OntoPlato.md': [
      '---',
      'ontology_id: project-53697029',
      'ontology_type: project',
      'title: OntoPlato',
      '---',
      '# OntoPlato',
      '企业级本体平台。',
      '',
    ].join('\n'),
    'ontoplato/能力/技能系统.md': [
      '---',
      'ontology_id: capability-81479006',
      'ontology_type: capability',
      'title: 技能系统',
      'project_id: project-53697029',
      '---',
      '# 技能系统',
      '',
      '## 来源',
      '非需求文档中的来源节应原样保留 NON_REQ_SOURCE_KEEP。',
      '',
    ].join('\n'),
    'ontoplato/规范/产品规范.md': [
      '---',
      'ontology_id: standard-10000001',
      'ontology_type: standard',
      'title: 产品规范',
      'project_id: project-53697029',
      '---',
      '# 产品规范',
      '正文内容。',
      '',
    ].join('\n'),
    'ontoplato/版本/5.0.md': [
      '---',
      'ontology_id: version-50000001',
      'ontology_type: version',
      'title: OntoPlato 5.0',
      'project_id: project-53697029',
      'version: "5.0"',
      'state: 开发基线',
      '---',
      '# OntoPlato 5.0',
      '',
    ].join('\n'),
    'ontoplato/需求/产品反馈收集与回流.md': [
      '---',
      'ontology_id: requirement-47960249',
      'ontology_type: requirement',
      'title: 产品反馈收集与回流',
      'project_id: project-53697029',
      'status: 已明确',
      'destination: 进产品',
      'targets:',
      '  - capability-81479006',
      '  - method-20000001',
      '---',
      '# 产品反馈收集与回流',
      '',
      '## 为谁、要什么',
      '',
      '给 OntoPlato 产品团队收集反馈。',
      '',
      '```markdown',
      '## 来源',
      '代码块内的示例标题必须保留 CODE_BLOCK_SOURCE_KEEP',
      '```',
      '',
      '## 来源（2026-12-15，企微采集）',
      '',
      '- 群聊原话 CHAT_QUOTE_MUST_STRIP',
      '',
      '### 追加来源（2026-12-16）',
      '',
      '- 会议编号 MEETING_ID_MUST_STRIP',
      '',
      '## 来源补充（2026-12-17）',
      '',
      '- 补充原话 EXTRA_QUOTE_MUST_STRIP',
      '',
      '## 已定方案',
      '',
      '采用 Praxis 流程和只读 MCP 接入。',
      '',
      '## 来源',
      '',
      '- 末尾原话 TAIL_QUOTE_MUST_STRIP',
      '',
    ].join('\n'),
    'ontoplato/需求/archive/已做决定.md': [
      '---',
      'ontology_id: requirement-90000001',
      'ontology_type: requirement',
      'title: 历史已归档需求',
      'project_id: project-53697029',
      'status: 不做',
      'targets:',
      '  - capability-81479006',
      '  - method-20000001',
      '---',
      '# 历史已归档需求',
      '',
      '## 结论',
      '明确不做，避免重复提报。',
      '',
      '## 来源与背景',
      '归档原话 ARCHIVED_QUOTE_MUST_STRIP',
      '',
    ].join('\n'),
    'ontoplato/工作/实施工作.md': [
      '---',
      'ontology_id: work_item-54252411',
      'ontology_type: work_item',
      'title: 内部实施过程',
      'project_id: project-53697029',
      'progress: 实施中',
      'requirement_ids:',
      '  - requirement-47960249',
      'targets:',
      '  - capability-81479006',
      '  - method-20000001',
      '---',
      '工作过程秘密 WORK_SECRET',
      '',
    ].join('\n'),
    'ontoplato/工作/重复工作.md': [
      '---',
      'ontology_id: work_item-54252411',
      'ontology_type: work_item',
      'title: 重复主键的工作',
      'project_id: project-53697029',
      'progress: 实施中',
      '---',
      '故意制造范围外的主键重复 issue，验证不泄漏到 MCP。',
      '',
    ].join('\n'),
    'ontoplato/工作/进度助手实施.md': [
      '---',
      'ontology_id: work_item-60000001',
      'ontology_type: work_item',
      'title: WORK_TITLE_SECRET_ACTIVE',
      'project_id: project-53697029',
      'progress: 实施中',
      'requirement_ids:',
      '  - requirement-47960249',
      'plugins:',
      '  codexhost:',
      '    owner_thread: codex://threads/OWNER_THREAD_SECRET',
      '---',
      '工作正文 WORK_BODY_SECRET_ACTIVE',
      '',
    ].join('\n'),
    'ontoplato/工作/archive/已交付工作.md': [
      '---',
      'ontology_id: work_item-60000002',
      'ontology_type: work_item',
      'title: WORK_TITLE_SECRET_ARCHIVED',
      'project_id: project-53697029',
      'progress: 已交付',
      'requirement_ids:',
      '  - requirement-47960249',
      '---',
      '归档工作正文 WORK_BODY_SECRET_ARCHIVED',
      '',
    ].join('\n'),
    'ontoplato/方法/部署方法.md': [
      '---',
      'ontology_id: method-20000001',
      'ontology_type: method',
      'title: 内部部署方法',
      'project_id: project-53697029',
      '---',
      '方法秘密 METHOD_SECRET',
      '',
    ].join('\n'),
    'ontoplato/记录/环境记录.md': [
      '---',
      'ontology_id: record-30000001',
      'ontology_type: record',
      'title: 测试环境地址',
      'project_id: project-53697029',
      'observes:',
      '  - capability-81479006',
      '---',
      '内网密码 RECORD_SECRET',
      '',
    ].join('\n'),
    'ontoplato/资料/会议纪要.md': [
      '---',
      'ontology_id: material-40000001',
      'ontology_type: material',
      'title: 原始会议纪要',
      'project_id: project-53697029',
      'supports:',
      '  - requirement-47960249',
      '---',
      '会议原话 MATERIAL_SECRET',
      '',
    ].join('\n'),
    'other/Other.md': [
      '---',
      'ontology_id: project-99999999',
      'ontology_type: project',
      'title: 其他项目',
      '---',
      '其他项目秘密 OTHER_PROJECT_SECRET',
      '',
    ].join('\n'),
    'other/其他需求.md': [
      '---',
      'ontology_id: requirement-99999998',
      'ontology_type: requirement',
      'title: 其他项目需求',
      'project_id: project-99999999',
      'status: 已明确',
      '---',
      '其他项目需求内容 OTHER_REQ_SECRET',
      '',
    ].join('\n'),
    '.infohub/批注/2026-12-16-abcdef02.md': [
      '---',
      'target: work_item-60000001',
      'author: alice',
      'created: 2026-12-16T06:00:00.000Z',
      '---',
      '工作批注 WORK_ANNOTATION_SECRET',
      '',
    ].join('\n'),
    '.infohub/批注/2026-12-15-abcdef01.md': [
      '---',
      'target: requirement-47960249',
      'author: alice',
      'created: 2026-12-15T06:00:00.000Z',
      '---',
      '内部批注 ANNOTATION_SECRET',
      '',
    ].join('\n'),
  };

  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(alice, relative);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content);
  }
  await git(alice, ['add', '.']);
  await git(alice, ['commit', '-m', 'initial shared fixture']);
  await git(alice, ['push', 'origin', 'main']);

  await save(path.join(alice, '.git/infohub-sync/web-account.json'), { id: 1 });
  await save(path.join(alice, '.git/infohub-sync/config.json'), {
    workspaceLock: true,
    identity: { user: 'Alice', email: 'alice@test.local', machine: '网页/128' },
  });
  const aliceClient = await Client.open(alice);
  await aliceClient.tick();

  // Uncommitted local edit in Alice's working tree must never leak via MCP.
  await writeFile(path.join(alice, 'ontoplato/需求/未发布草稿.md'), [
    '---',
    'ontology_id: requirement-77777777',
    'ontology_type: requirement',
    'title: 本地未发布草稿',
    'project_id: project-53697029',
    'status: 待澄清',
    '---',
    'DIRTY_WORKSPACE_SECRET',
    '',
  ].join('\n'));

  // Provision a second workspace that has NOT fetched main yet (simulating a newly logged-in user).
  const newcomer = path.join(workspaceRoot, 'newcomer');
  await mkdir(newcomer, { recursive: true });
  await git(newcomer, ['init', '--initial-branch=main']);
  await git(newcomer, ['remote', 'add', 'origin', remote]);
  await save(path.join(newcomer, '.git/infohub-sync/web-account.json'), { id: 2 });

  // Peer clone for pushing subsequent main commits.
  await git(home, ['clone', remote, peer]);
  await git(peer, ['config', 'user.name', 'Peer']);
  await git(peer, ['config', 'user.email', 'peer@test.local']);

  await mkdir(staticDir, { recursive: true });
  await writeFile(path.join(staticDir, 'index.html'), '<!doctype html><title>SPA</title>');

  const credentialsFile = path.join(home, 'oauth.json');
  await save(credentialsFile, { clientId: 'id', clientSecret: 'secret' });
  const apiOrigin = await mockOAuth(t);

  const settings = {
    version: 1,
    shared: true,
    origin: ORIGIN,
    staticDir,
    workspaceRoot,
    sessionDir,
    repository: remote,
    machine: '网页/128',
    oauth: { provider: 'gitlab', browserOrigin: 'https://git.example.test', apiOrigin, project: 8568, credentialsFile },
    mcp: {
      tokens: [
        {
          name: 'ontoplato-feedback-evaluator',
          tokenHash: TOKEN_HASH,
          scope: {
            projectId: 'project-53697029',
            types: ['project', 'capability', 'standard', 'version', 'requirement'],
          },
        },
      ],
    },
  };

  const app = await createWebServer(settings);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const mcpPost = (payload, token = TOKEN) => fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

  const callTool = async (name, args = {}) => {
    const res = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.error, undefined, `unexpected RPC error: ${JSON.stringify(body.error)}`);
    const text = body.result.content[0].text;
    return { isError: Boolean(body.result.isError), text, data: body.result.isError ? null : JSON.parse(text) };
  };

  return { base, settings, alice, aliceClient, peer, mcpPost, callTool };
}

test('MCP rejects missing/invalid tokens, disallows non-POST and write calls, and requires shared vault', async t => {
  const f = await mcpFixture(t);

  // Missing or wrong Bearer token -> 401 with WWW-Authenticate.
  for (const headers of [{}, { Authorization: 'Bearer wrong-token' }, { Authorization: `Basic ${TOKEN}` }]) {
    const res = await fetch(`${f.base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
  }

  // Unauthenticated GET /mcp must NOT fall back to SPA static index.html.
  assert.equal((await fetch(`${f.base}/mcp`)).status, 401);
  // Authenticated GET / DELETE -> 405 Allow: POST.
  for (const method of ['GET', 'DELETE']) {
    const res = await fetch(`${f.base}/mcp`, { method, headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'POST');
  }
  // MCP Bearer token cannot access Web API endpoints.
  assert.equal((await fetch(`${f.base}/api/find?source=workspace&arg=--type&arg=project`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status, 401);

  // Streamable HTTP handshake + tools/list exposes ONLY the 3 read-only infohub_* tools.
  const initRes = await f.mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } });
  assert.equal(initRes.status, 200);
  const init = await initRes.json();
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.deepEqual(init.result.capabilities, { tools: {} });

  const notifRes = await f.mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notifRes.status, 202);

  const listRes = await f.mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const list = await listRes.json();
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['infohub_find', 'infohub_get', 'infohub_around']);
  assert.ok(list.result.tools.every(tool => tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint === false));

  // No write tools or non-tool MCP surfaces.
  for (const toolName of ['infohub_write', 'infohub_annotate', 'infohub_delete', 'find', 'get', 'around']) {
    const res = await (await f.mcpPost({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: toolName, arguments: {} } })).json();
    assert.equal(res.error.code, -32602);
  }
  for (const method of ['resources/list', 'prompts/list']) {
    const res = await (await f.mcpPost({ jsonrpc: '2.0', id: 4, method })).json();
    assert.equal(res.error.code, -32601);
  }

  // Personal vault (shared: false) refuses to enable MCP.
  await assert.rejects(() => createWebServer({ ...f.settings, shared: false }), /共享库/);
});

test('MCP enforces OntoPlato read-only scope across find, get, around, strips requirement source sections, and stays fresh on main', async t => {
  const f = await mcpFixture(t);

  // 1. infohub_find returns ONLY allowed OntoPlato objects (including archived requirement) and no out-of-scope issues.
  const allByProject = await f.callTool('infohub_find', { project: 'project-53697029' });
  assert.equal(allByProject.isError, false);
  const ids = allByProject.data.objects.map(object => object.id).sort();
  assert.deepEqual(ids, [
    'capability-81479006',
    'requirement-47960249',
    'requirement-90000001',
    'standard-10000001',
    'version-50000001',
  ]);
  assert.deepEqual(allByProject.data.issues, []);

  const projects = await f.callTool('infohub_find', { type: 'project' });
  assert.deepEqual(projects.data.objects.map(object => object.id), ['project-53697029']);

  // Out-of-scope types, ontology rules, other projects, annotations, dirty working tree, and stripped source text are invisible to find.
  for (const type of ['work_item', 'method', 'record', 'material']) {
    const res = await f.callTool('infohub_find', { type });
    assert.equal(res.isError, false);
    assert.deepEqual(res.data.objects, []);
  }
  for (const secret of [
    'RULE_SECRET_DO_NOT_LEAK',
    'CHAT_QUOTE_MUST_STRIP',
    'MEETING_ID_MUST_STRIP',
    'EXTRA_QUOTE_MUST_STRIP',
    'TAIL_QUOTE_MUST_STRIP',
    'ARCHIVED_QUOTE_MUST_STRIP',
    'WORK_SECRET',
    'METHOD_SECRET',
    'RECORD_SECRET',
    'MATERIAL_SECRET',
    'OTHER_PROJECT_SECRET',
    'OTHER_REQ_SECRET',
    'ANNOTATION_SECRET',
    'DIRTY_WORKSPACE_SECRET',
  ]) {
    const res = await f.callTool('infohub_find', { text: secret });
    assert.equal(res.isError, false);
    assert.deepEqual(res.data.objects, [], `secret leaked in find: ${secret}`);
  }
  // Other project cannot be resolved via --project.
  const otherProj = await f.callTool('infohub_find', { project: 'project-99999999' });
  assert.equal(otherProj.isError, true);

  // 2. infohub_get returns allowed objects with stripped requirement source sections and verbatim non-requirement body.
  const reqDoc = await f.callTool('infohub_get', { target: 'requirement-47960249' });
  assert.equal(reqDoc.isError, false);
  assert.equal(reqDoc.data.object.url, `${ORIGIN}/o/requirement-47960249`);
  assert.equal(reqDoc.data.annotations, undefined);
  assert.match(reqDoc.data.body, /给 OntoPlato 产品团队收集反馈/);
  assert.match(reqDoc.data.body, /CODE_BLOCK_SOURCE_KEEP/);
  assert.match(reqDoc.data.body, /采用 Praxis 流程和只读 MCP 接入/);
  for (const stripped of ['CHAT_QUOTE_MUST_STRIP', 'MEETING_ID_MUST_STRIP', 'EXTRA_QUOTE_MUST_STRIP', 'TAIL_QUOTE_MUST_STRIP']) {
    assert.doesNotMatch(reqDoc.data.body, new RegExp(stripped));
  }

  // Archived requirement is readable and also has its "来源与背景" stripped.
  const archivedReq = await f.callTool('infohub_get', { target: 'requirement-90000001' });
  assert.equal(archivedReq.isError, false);
  assert.match(archivedReq.data.body, /明确不做/);
  assert.doesNotMatch(archivedReq.data.body, /ARCHIVED_QUOTE_MUST_STRIP/);

  // Non-requirement (capability) keeps its body verbatim, including any "## 来源" heading.
  const capDoc = await f.callTool('infohub_get', { target: 'capability-81479006' });
  assert.equal(capDoc.isError, false);
  assert.match(capDoc.data.body, /NON_REQ_SOURCE_KEEP/);

  // Out-of-scope IDs and paths are reported as non-existent by infohub_get.
  for (const target of [
    'work_item-54252411',
    'method-20000001',
    'record-30000001',
    'material-40000001',
    'standard-20438998',
    'ontology/本库对象类与写法.md',
    'ontoplato/工作/实施工作.md',
    'project-99999999',
    'requirement-99999998',
    'requirement-77777777',
  ]) {
    const res = await f.callTool('infohub_get', { target });
    assert.equal(res.isError, true, `expected get to reject out-of-scope target: ${target}`);
    assert.match(res.text, /找不到对象/);
  }

  // 3. infohub_around expands ONLY within scope and preserves CLI archived semantics.
  const aroundCapDefault = await f.callTool('infohub_around', { targets: ['capability-81479006'] });
  assert.equal(aroundCapDefault.isError, false);
  assert.equal(aroundCapDefault.data.annotations, undefined);
  const defaultNeighborIds = aroundCapDefault.data.groups.flatMap(group => group.objects.map(object => object.id));
  assert.deepEqual(defaultNeighborIds.sort(), ['project-53697029', 'requirement-47960249']);
  assert.ok(aroundCapDefault.data.groups.every(group => ['project', 'capability', 'standard', 'version', 'requirement'].includes(group.type)));

  const aroundCapArchived = await f.callTool('infohub_around', { targets: ['capability-81479006'], include_archived: true });
  const archivedNeighborIds = aroundCapArchived.data.groups.flatMap(group => group.objects.map(object => object.id));
  assert.deepEqual(archivedNeighborIds.sort(), ['project-53697029', 'requirement-47960249', 'requirement-90000001']);

  // Outgoing edge to an out-of-scope method and incoming serves from work_item are both invisible.
  const aroundReq = await f.callTool('infohub_around', { targets: ['requirement-47960249'] });
  assert.deepEqual(aroundReq.data.groups.flatMap(group => group.objects.map(object => object.id)).sort(), ['capability-81479006', 'project-53697029']);
  const aroundServes = await f.callTool('infohub_around', { targets: ['requirement-47960249'], relation: 'serves' });
  assert.deepEqual(aroundServes.data.groups, []);

  const aroundOutOfScope = await f.callTool('infohub_around', { targets: ['work_item-54252411'] });
  assert.equal(aroundOutOfScope.isError, true);
  assert.match(aroundOutOfScope.text, /找不到起点对象/);

  // 4. Publishing a new requirement to main becomes visible immediately after sync fetches main.
  await writeFile(path.join(f.peer, 'ontoplato/需求/新发布需求.md'), [
    '---',
    'ontology_id: requirement-55555555',
    'ontology_type: requirement',
    'title: 新发布需求',
    'project_id: project-53697029',
    'status: 待澄清',
    '---',
    '# 新发布需求',
    '刚推上 main 的正文。',
    '',
  ].join('\n'));
  await git(f.peer, ['add', '.']);
  await git(f.peer, ['commit', '-m', 'publish new requirement']);
  await git(f.peer, ['push', 'origin', 'main']);
  await f.aliceClient.tick();

  const fresh = await f.callTool('infohub_get', { target: 'requirement-55555555' });
  assert.equal(fresh.isError, false);
  assert.match(fresh.data.body, /刚推上 main 的正文/);
});

test('MCP requirements carry only the progress counts of the work serving them, and {} when no work serves them', async t => {
  const f = await mcpFixture(t);
  const linked = { 实施中: 1, 已交付: 1 };
  const responses = [];
  const call = async (name, args) => {
    const res = await f.callTool(name, args);
    assert.equal(res.isError, false, res.text);
    responses.push(res.text);
    return res.data;
  };

  // Active and archived work both count; a requirement nothing serves gets {}, never an inferred status.
  const found = await call('infohub_find', { type: 'requirement' });
  assert.deepEqual(Object.fromEntries(found.objects.map(object => [object.id, object.linked_work_progress])), {
    'requirement-47960249': linked,
    'requirement-90000001': {},
  });
  assert.equal(found.objects[0].frontmatter.linked_work_progress, undefined);

  const got = await call('infohub_get', { target: 'requirement-47960249' });
  assert.deepEqual(got.object.linked_work_progress, linked);
  assert.deepEqual((await call('infohub_get', { target: 'requirement-90000001' })).object.linked_work_progress, {});

  const around = await call('infohub_around', { targets: ['requirement-47960249', 'capability-81479006'], include_archived: true });
  assert.deepEqual(around.from.find(object => object.id === 'requirement-47960249').linked_work_progress, linked);
  const neighbours = around.groups.flatMap(group => group.objects).filter(object => object.type === 'requirement');
  assert.deepEqual(Object.fromEntries(neighbours.map(object => [object.id, object.linked_work_progress])), {
    'requirement-47960249': linked,
    'requirement-90000001': {},
  });
  await call('infohub_around', { targets: ['requirement-47960249'], relation: 'serves' });

  // Nothing about the work itself leaks: no ID, title, path, body, plugin field or annotation.
  for (const text of responses) {
    for (const secret of [
      'work_item-60000001',
      'work_item-60000002',
      'WORK_TITLE_SECRET_ACTIVE',
      'WORK_TITLE_SECRET_ARCHIVED',
      '工作/',
      'WORK_BODY_SECRET',
      'owner_thread',
      'OWNER_THREAD_SECRET',
      'WORK_ANNOTATION_SECRET',
    ]) assert.doesNotMatch(text, new RegExp(secret), `work detail leaked: ${secret}`);
  }

  // find cannot select requirements by any work field, and work stays unreachable directly.
  for (const args of [
    { where: ['progress=实施中'] },
    { where: ['requirement_ids=requirement-47960249'] },
    { has: ['linked_work_progress'] },
    { has: ['owner_thread'] },
    { text: 'WORK_TITLE_SECRET_ACTIVE' },
  ]) {
    assert.deepEqual((await call('infohub_find', args)).objects, [], JSON.stringify(args));
  }
  for (const target of ['work_item-60000001', 'ontoplato/工作/archive/已交付工作.md']) {
    const res = await f.callTool('infohub_get', { target });
    assert.equal(res.isError, true);
    assert.match(res.text, /找不到对象/);
  }
});

test('stripSourceSections preserves non-source content untouched and removes all headings starting with 来源', () => {
  const unchanged = '# 标题\n\n## 背景\n内容里提到来源二字不删。\n';
  assert.equal(stripSourceSections(unchanged), unchanged);

  const nested = [
    '# 标题',
    '',
    '## 为谁、要什么',
    '主体内容。',
    '',
    '### 来源明细',
    '三级来源应被去掉。',
    '',
    '### 补充说明',
    '同级非来源应保留。',
    '',
    '## 来源',
    '```md',
    '## 假的非来源标题（在代码块内，不应中断跳过）',
    '```',
    '仍在来源节内。',
    '',
  ].join('\n');
  assert.equal(stripSourceSections(nested), [
    '# 标题',
    '',
    '## 为谁、要什么',
    '主体内容。',
    '',
    '### 补充说明',
    '同级非来源应保留。',
    '',
  ].join('\n'));
});
