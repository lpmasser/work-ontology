import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOverview } from './overview.mjs';

function object(id, type, path, frontmatter = {}, title = id) {
  return { id, type, title, path, frontmatter };
}

function requirement(id, path, frontmatter = {}, title = id) {
  return object(id, 'requirement', path, { project_id: 'project-1', status: '待澄清', ...frontmatter }, title);
}

function overview(objects, { issues = [], model, webUrl } = {}) {
  return buildOverview({ objects: new Map(objects.map(item => [item.id, item])), issues }, { model, webUrl });
}

function modelWithStatuses(values) {
  return { objectTypes: { requirement: { properties: { status: { values } } } } };
}

test('includes only open non-archived requirements, grouped by directory relative to the project with capability tags', () => {
  const result = overview([
    object('project-1', 'project', 'ontoplato/OntoPlato.md', {}, 'OntoPlato'),
    object('project-empty', 'project', 'empty/Empty.md', {}, 'Empty'),
    object('cap-agent', 'capability', 'ontoplato/frontend/智能体/智能体.md', { project_id: 'project-1' }, '智能体'),
    object('cap-data', 'capability', 'ontoplato/backend/数据/数据.md', { project_id: 'project-1' }, '数据接入'),
    object('std-1', 'standard', 'ontoplato/规范/规范.md', { project_id: 'project-1' }, '编码规范'),
    object('work-1', 'work_item', 'ontoplato/工作/w.md', { project_id: 'project-1', progress: '实施中' }, '实施中工作'),
    requirement('req-agent-shelved', 'ontoplato/frontend/智能体/需求/a.md', {
      status: '搁置', updated: '2026-12-15', targets: ['cap-agent', 'cap-data', 'std-1', 'cap-agent'],
    }, '搁置智能体需求'),
    requirement('req-agent-clear', 'ontoplato/frontend/智能体/需求/b.md', {
      status: '已明确', updated: '2026-12-10', targets: ['cap-agent'],
    }, '明确智能体需求'),
    requirement('req-agent-decision', 'ontoplato/frontend/智能体/需求/d.md', {
      status: '待决策', updated: '2026-12-12', targets: ['cap-agent'],
    }, '待决策智能体需求'),
    requirement('req-agent-clarify', 'ontoplato/frontend/智能体/需求/c.md', {
      status: '待澄清', updated: '2026-12-01',
    }, '待澄清智能体需求'),
    requirement('req-root-new', 'ontoplato/需求/root-new.md', {
      status: '已明确', updated: '2026-12-14', targets: ['cap-data', 'cap-agent'],
    }, '跨模块较新'),
    requirement('req-root-old', 'ontoplato/需求/root-old.md', {
      status: '已明确', updated: '2026-12-02',
    }, '跨模块较旧'),
    requirement('req-root-nodate', 'ontoplato/需求/root-nodate.md', {
      status: '已明确',
    }, '跨模块无日期'),
    requirement('req-satisfied', 'ontoplato/frontend/智能体/需求/done.md', { status: '已满足', updated: '2026-12-15' }),
    requirement('req-dropped', 'ontoplato/需求/drop.md', { status: '不做', updated: '2026-12-15' }),
    requirement('req-archived', 'ontoplato/需求/archive/old.md', { status: '待澄清', updated: '2026-12-15' }),
  ], {
    model: modelWithStatuses(['待澄清', '待决策', '已明确', '已满足', '搁置', '不做']),
    webUrl: 'https://infohub.example.test',
  });

  assert.equal(result.version, 4);
  assert.deepEqual(Object.keys(result).sort(), ['issues', 'projects', 'references', 'version']);

  const empty = result.projects.find(p => p.id === 'project-empty');
  assert.deepEqual(empty, {
    id: 'project-empty',
    title: 'Empty',
    totalCount: 0,
    statusCounts: { 待澄清: 0, 待决策: 0, 已明确: 0, 搁置: 0 },
    modules: [],
  });
  assert.deepEqual(Object.keys(empty.statusCounts), ['待澄清', '待决策', '已明确', '搁置']);

  const ontoplato = result.projects.find(p => p.id === 'project-1');
  assert.equal(ontoplato.totalCount, 7);
  assert.deepEqual(ontoplato.statusCounts, { 待澄清: 1, 待决策: 1, 已明确: 4, 搁置: 1 });
  assert.deepEqual(ontoplato.modules.map(m => [m.key, m.title]), [
    ['frontend/智能体', 'frontend/智能体'],
    ['', '跨模块（项目级）'],
  ]);

  const agentReqs = ontoplato.modules[0].requirements;
  assert.deepEqual(agentReqs.map(r => [r.id, r.status]), [
    ['req-agent-clarify', '待澄清'],
    ['req-agent-decision', '待决策'],
    ['req-agent-clear', '已明确'],
    ['req-agent-shelved', '搁置'],
  ]);
  assert.deepEqual(agentReqs[3], {
    id: 'req-agent-shelved',
    title: '搁置智能体需求',
    status: '搁置',
    updated: '2026-12-15',
    path: 'ontoplato/frontend/智能体/需求/a.md',
    url: 'https://infohub.example.test/o/req-agent-shelved',
    capabilities: [
      { id: 'cap-agent', title: '智能体', path: 'ontoplato/frontend/智能体/智能体.md', url: 'https://infohub.example.test/o/cap-agent' },
      { id: 'cap-data', title: '数据接入', path: 'ontoplato/backend/数据/数据.md', url: 'https://infohub.example.test/o/cap-data' },
    ],
  });

  assert.deepEqual(ontoplato.modules[1].requirements.map(r => [r.id, r.updated]), [
    ['req-root-new', '2026-12-14'],
    ['req-root-old', '2026-12-02'],
    ['req-root-nodate', null],
  ]);
});

test('unresolved project references retain requirements alongside the index issue instead of dropping them', () => {
  const issues = [{ path: 'orphan/需求/a.md', message: '所属项目无法解析' }];
  const result = overview([requirement('orphan', 'orphan/需求/a.md', { project_id: 'missing-project' })], { issues });
  assert.equal(result.projects[0].id, 'missing-project');
  assert.equal(result.projects[0].totalCount, 1);
  assert.equal(result.projects[0].modules[0].title, 'orphan');
  assert.deepEqual(result.issues, issues);
});

test('the reference map uses every indexed object, preserves exact paths and refreshes titles without reconstructing ontology data', () => {
  const current = object('project-1', 'project', '中文 空格/项目 #1.md', {}, '中文项目');
  const result = overview([current, object('capability-1', 'capability', 'capability-1.md')]);
  assert.deepEqual(result.references, {
    'project-1': { title: '中文项目', path: '中文 空格/项目 #1.md' },
    'capability-1': { title: 'capability-1', path: 'capability-1.md' },
  });
  assert.equal(Object.hasOwn(result.references, 'unknown'), false);
  current.title = '新标题';
  current.path = '移动/项目.md';
  assert.deepEqual(overview([current]).references, {
    'project-1': { title: '新标题', path: '移动/项目.md' },
  });
});

test('statusCounts follows the vault model open statuses and omits 待决策 when not enabled', () => {
  const result = overview([
    object('project-1', 'project', 'proj/P.md', {}, 'P'),
    requirement('req-1', 'proj/需求/a.md', { status: '待澄清', updated: '2026-12-16' }, '待澄清项'),
  ], { model: modelWithStatuses(['待澄清', '已明确', '已满足', '搁置', '不做']) });
  assert.deepEqual(Object.keys(result.projects[0].statusCounts), ['待澄清', '已明确', '搁置']);
  assert.deepEqual(result.projects[0].statusCounts, { 待澄清: 1, 已明确: 0, 搁置: 0 });
});
