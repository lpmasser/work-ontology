import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile, copyFile, symlink, rename, realpath } from 'node:fs/promises';
import { findExecutable } from '../core/runtime.mjs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main } from './infohub.mjs';
import { serializeAnnotation, annotationPath } from '../core/annotations.mjs';

async function writeAnnotation(root, id, fields) {
  const file = path.join(root, annotationPath(id));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, serializeAnnotation({ author: 'agent', created: '2026-11-09T00:00:00Z', ...fields }));
}

const testModel = {
  rulesPath: 'ontology/本库对象类与写法.md',
  folders: ['ontology', 'docs'],
  primaryKey: 'ontology_id',
  properties: {
    ontology_id: { type: 'text', required: true },
    ontology_type: { type: 'text', required: true },
    title: { type: 'text', required: true }
  },
  objectTypes: {
    project: { label: '项目', properties: {} },
    standard: {
      label: '规范',
      properties: {
        project_id: { type: 'id', required: true },
        use_when: { type: 'text', required: false },
        applies_to: { type: 'id-list', required: false }
      }
    },
    method: {
      label: '工作方法',
      properties: {
        project_id: { type: 'id', required: true },
        use_when: { type: 'text', required: false },
        applies_to: { type: 'id-list', required: false }
      }
    },
    requirement: {
      label: '需求',
      properties: {
        project_id: { type: 'id', required: true },
        status: { type: 'text', required: true, values: ['待澄清', '已明确', '已满足', '搁置', '不做'] },
        destination: { type: 'text', required: false, values: ['进产品', '交付侧定制', '已有能力'] },
        targets: { type: 'id-list', required: false }
      }
    },
    work_item: {
      label: '工作',
      properties: {
        project_id: { type: 'id', required: true },
        progress: { type: 'text', required: true, values: ['未开始', '实施中', '已交付', '已取消'] },
        targets: { type: 'id-list', required: false }
      }
    },
    capability: {
      label: '能力',
      properties: {
        project_id: { type: 'id', required: true },
        attention: { type: 'text', required: false }
      }
    }
  },
  relations: {
    belongs_to: {
      sourceTypes: ['standard', 'method', 'requirement', 'work_item', 'capability'],
      sourceField: 'project_id',
      targetTypes: ['project'],
      targetField: 'ontology_id',
      cardinality: 'many-to-one',
      outgoingLabel: '所属项目',
      incomingLabel: '项目中的对象'
    },
    applies_to: {
      sourceTypes: ['standard', 'method'],
      sourceField: 'applies_to',
      targetTypes: ['project', 'capability'],
      targetField: 'ontology_id',
      cardinality: 'many-to-many',
      outgoingLabel: '适用对象',
      incomingLabel: '适用内容'
    },
    targets: {
      sourceTypes: ['requirement', 'work_item'],
      sourceField: 'targets',
      targetTypes: ['project', 'capability'],
      targetField: 'ontology_id',
      cardinality: 'many-to-many',
      outgoingLabel: '针对的对象',
      incomingLabel: '相关工作'
    }
  }
};

async function createFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'infohub-cli-test-'));
  await mkdir(path.join(root, 'ontology'), { recursive: true });
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await mkdir(path.join(root, 'docs', 'archive'), { recursive: true });

  await writeFile(
    path.join(root, 'ontology', 'ontology.json'),
    JSON.stringify(testModel, null, 2),
    'utf8'
  );

  // 项目 1 与项目 2
  await writeFile(
    path.join(root, 'docs', 'proj1.md'),
    '---\nontology_id: "project-1"\nontology_type: "project"\ntitle: "Alpha项目"\n---\n# Alpha项目入口\n',
    'utf8'
  );
  await writeFile(
    path.join(root, 'docs', 'proj2.md'),
    '---\nontology_id: "project-2"\nontology_type: "project"\ntitle: "Beta项目"\n---\n# Beta项目入口\n',
    'utf8'
  );

  // 能力上的批注供 brief 提示。
  await writeFile(
    path.join(root, 'docs', 'cap1.md'),
    '---\nontology_id: "cap-1"\nontology_type: "capability"\ntitle: "核心计算能力"\nproject_id: "project-1"\n---\n# 核心计算能力正文\n',
    'utf8'
  );
  await writeAnnotation(root, '2026-11-09-0000cap1', { target: 'cap-1', content: '注意内存泄露' });

  // 规范 1 (直接属于项目 1)
  await writeFile(
    path.join(root, 'docs', 'std1.md'),
    '---\nontology_id: "std-1"\nontology_type: "standard"\ntitle: "Alpha编码规范"\nproject_id: "project-1"\nuse_when: "改 Alpha 代码时"\n---\n# 规范正文\n',
    'utf8'
  );

  // 需求：待澄清且去向未定或进产品要等用户拍板；已明确、交付侧定制和归档的不进该节
  await writeFile(
    path.join(root, 'docs', 'req1.md'),
    '---\nontology_id: "req-1"\nontology_type: "requirement"\ntitle: "导出报表"\nproject_id: "project-1"\nstatus: "待澄清"\nupdated: "2026-11-01"\n---\n# 导出报表\n',
    'utf8'
  );
  await writeFile(
    path.join(root, 'docs', 'req2.md'),
    '---\nontology_id: "req-2"\nontology_type: "requirement"\ntitle: "产品化导出"\nproject_id: "project-1"\nstatus: "待澄清"\ndestination: "进产品"\nupdated: "2026-11-02"\n---\n# 产品化导出\n',
    'utf8'
  );
  await writeFile(
    path.join(root, 'docs', 'req3.md'),
    '---\nontology_id: "req-3"\nontology_type: "requirement"\ntitle: "交付定制导出"\nproject_id: "project-1"\nstatus: "待澄清"\ndestination: "交付侧定制"\n---\n# 交付定制导出\n',
    'utf8'
  );
  await writeFile(
    path.join(root, 'docs', 'req4.md'),
    '---\nontology_id: "req-4"\nontology_type: "requirement"\ntitle: "已明确需求"\nproject_id: "project-1"\nstatus: "已明确"\n---\n# 已明确需求\n',
    'utf8'
  );
  await writeFile(
    path.join(root, 'docs', 'archive', 'req5.md'),
    '---\nontology_id: "req-5"\nontology_type: "requirement"\ntitle: "归档需求"\nproject_id: "project-1"\nstatus: "待澄清"\n---\n# 归档需求\n',
    'utf8'
  );

  // 规范 2 (属于项目 2，但 applies_to 包含属于项目 1 的 cap-1)
  await writeFile(
    path.join(root, 'docs', 'std2.md'),
    '---\nontology_id: "std-2"\nontology_type: "standard"\ntitle: "通用跨项目规范"\nproject_id: "project-2"\napplies_to:\n  - "cap-1"\n---\n# 跨项目规范\n',
    'utf8'
  );

  // 方法 1 (带 use_when)
  await writeFile(
    path.join(root, 'docs', 'method1.md'),
    '---\nontology_id: "method-1"\nontology_type: "method"\ntitle: "发布流程"\nproject_id: "project-1"\nuse_when: "准备发版时"\n---\n# 发布流程正文\n',
    'utf8'
  );

  // 方法 2 (不带 use_when)
  await writeFile(
    path.join(root, 'docs', 'method2.md'),
    '---\nontology_id: "method-2"\nontology_type: "method"\ntitle: "应急排障"\nproject_id: "project-1"\n---\n# 排障正文\n',
    'utf8'
  );

  // 工作项 1 (实施中)
  await writeFile(
    path.join(root, 'docs', 'work1.md'),
    '---\nontology_id: "work-1"\nontology_type: "work_item"\ntitle: "重构引擎"\nproject_id: "project-1"\nprogress: "实施中"\ntargets:\n  - "cap-1"\n---\n# 引擎重构内容\n',
    'utf8'
  );

  // 工作项 2 (未开始)
  await writeFile(
    path.join(root, 'docs', 'work2.md'),
    '---\nontology_id: "work-2"\nontology_type: "work_item"\ntitle: "新增接口"\nproject_id: "project-1"\nprogress: "未开始"\n---\n# 接口内容\n',
    'utf8'
  );

  // 工作项 3 (已取消 -> 不应在进行中列出)
  await writeFile(
    path.join(root, 'docs', 'work3.md'),
    '---\nontology_id: "work-3"\nontology_type: "work_item"\ntitle: "废弃特性"\nproject_id: "project-1"\nprogress: "已取消"\n---\n# 废弃内容\n',
    'utf8'
  );

  // 坏 YAML 文件
  await writeFile(
    path.join(root, 'docs', 'bad.md'),
    '---\nontology_id: [broken yaml\n---\n',
    'utf8'
  );

  return root;
}

async function runCli(argv, envHome = null) {
  const origLog = console.log;
  const origError = console.error;
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const origHome = process.env[homeKey];

  const logs = [];
  const errors = [];
  console.log = (...args) => logs.push(args.join(' '));
  console.error = (...args) => errors.push(args.join(' '));
  if (envHome) process.env[homeKey] = envHome;

  try {
    const code = await main(argv);
    return { code, stdout: logs.join('\n'), stderr: errors.join('\n') };
  } catch (err) {
    return { code: 1, error: err, stdout: logs.join('\n'), stderr: err.message };
  } finally {
    console.log = origLog;
    console.error = origError;
    if (envHome) process.env[homeKey] = origHome;
  }
}

test('brief outputs the five sections with correct filtering rules', async () => {
  const root = await createFixture();
  try {
    // 1. 通过 ID 精确匹配
    const res = await runCli(['--root', root, 'brief', 'project-1']);
    assert.equal(res.code, 0);

    // ① 项目入口
    assert.ok(res.stdout.includes('项目入口: docs/proj1.md'));

    // ② 适用规范: std-1 (project_id 匹配) 和 std-2 (applies_to 属于该项目的 cap-1)
    assert.ok(res.stdout.includes('Alpha编码规范 — 改 Alpha 代码时 — docs/std1.md'));
    assert.ok(res.stdout.includes('通用跨项目规范 — 未写何时使用 — docs/std2.md'));

    // ③ 工作方法: method-1 (带 use_when) 与 method-2 (未写何时使用)
    assert.ok(res.stdout.includes('发布流程 — 准备发版时 — docs/method1.md'));
    assert.ok(res.stdout.includes('应急排障 — 未写何时使用 — docs/method2.md'));

    // ④ 进行中的工作只显示 progress: work-1 (实施中) 和 work-2 (未开始)，不含 work-3 (已取消)
    assert.ok(res.stdout.includes('进行中的工作:'));
    assert.ok(res.stdout.includes('重构引擎 [实施中] — docs/work1.md'));
    assert.ok(res.stdout.includes('新增接口 [未开始] — docs/work2.md'));
    assert.ok(!res.stdout.includes('废弃特性'));

    // ⑤ 待你拍板的需求: 待澄清且去向未定或进产品，排除已明确、交付侧定制和归档的
    assert.ok(res.stdout.includes('待你拍板的需求:'));
    assert.ok(res.stdout.includes('导出报表 [待澄清] — docs/req1.md'));
    assert.ok(res.stdout.includes('产品化导出 [待澄清] — docs/req2.md'));
    assert.ok(!res.stdout.includes('交付定制导出'));
    assert.ok(!res.stdout.includes('已明确需求'));
    assert.ok(!res.stdout.includes('归档需求'));

    // ⑥ 需关注: 本项目有正文批注的能力
    assert.ok(res.stdout.includes('核心计算能力：1 条批注；注意内存泄露 — docs/cap1.md'));

    // 2. 通过 title 精确匹配
    const resTitle = await runCli(['--root', root, 'brief', 'Alpha项目']);
    assert.equal(resTitle.code, 0);
    assert.ok(resTitle.stdout.includes('项目入口: docs/proj1.md'));

    // 3. 项目不存在时报错并列出全部项目
    const resMissing = await runCli(['--root', root, 'brief', 'NonExistent']);
    assert.equal(resMissing.code, 1);
    assert.ok(resMissing.stderr.includes('找不到项目 "NonExistent"'));
    assert.ok(resMissing.stderr.includes('project-1'));
    assert.ok(resMissing.stderr.includes('project-2'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('installed brief refreshes OpenCode instructions and the InfoHub Skill after a tool update', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'infohub-opencode-'));
  const root = await createFixture();
  t.after(() => Promise.all([home, root].map(directory => rm(directory, { recursive: true, force: true }))));
  const defaultDir = path.join(home, '.config/opencode');
  const overrideDir = path.join(home, 'OpenCode profile');
  const xdgConfig = path.join(home, 'XDG config');
  await mkdir(defaultDir, { recursive: true });
  await mkdir(overrideDir);
  await mkdir(path.join(xdgConfig, 'opencode'), { recursive: true });
  // A shared Antigravity directory can exist without the CLI.
  await mkdir(path.join(home, '.gemini/antigravity'), { recursive: true });
  const sharedRules = path.join(home, '.gemini/GEMINI.md');
  const existingRules = '手写 Antigravity 指令  \n\n';
  await writeFile(sharedRules, existingRules);

  const configDir = path.join(home, '.config/infohub');
  await mkdir(configDir);
  const cli = path.join(import.meta.dirname, 'infohub.mjs');
  await writeFile(path.join(configDir, 'config.json'), JSON.stringify({
    repositories: [{ root, repository: 'fixture' }],
    runtime: { cli, node: process.execPath, git: findExecutable('git') },
  }));
  const brief = `const { run } = await import(${JSON.stringify(new URL('./infohub.mjs', import.meta.url).href)});
    await run(['brief', 'project-1'], true);`;
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.XDG_CONFIG_HOME;
  delete env.OPENCODE_CONFIG_DIR;
  const prefix = 'OpenCode 手写前言  \n\n';
  const suffix = '\n\nOpenCode 手写补充  \n';
  const old = prefix + '<!-- infohub:begin old -->\n过期内容\n<!-- infohub:end -->' + suffix;
  const source = path.resolve(import.meta.dirname, '../skill/SKILL.md');
  for (const [directory, settings] of [
    [defaultDir, {}],
    [overrideDir, { XDG_CONFIG_HOME: xdgConfig, OPENCODE_CONFIG_DIR: overrideDir }],
  ]) {
    const instructions = path.join(directory, 'AGENTS.md');
    await writeFile(instructions, old);
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', brief], {
      env: { ...env, ...settings }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /项目入口/);
    const refreshed = await readFile(instructions, 'utf8');
    assert.ok(refreshed.startsWith(prefix + '<!-- infohub:begin'));
    assert.ok(refreshed.endsWith('<!-- infohub:end -->' + suffix));
    assert.doesNotMatch(refreshed, /过期内容/);
    assert.equal(await realpath(path.join(directory, 'skills/infohub/SKILL.md')), await realpath(source));
  }
  await assert.rejects(readFile(path.join(xdgConfig, 'opencode/AGENTS.md')), { code: 'ENOENT' });
  assert.equal(await readFile(sharedRules, 'utf8'), existingRules);
  await assert.rejects(readFile(path.join(home, '.gemini/config/skills/infohub/SKILL.md')), { code: 'ENOENT' });
});

test('brief excludes archived standards and methods', async t => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await rename(path.join(root, 'docs/std2.md'), path.join(root, 'docs/archive/std2.md'));
  await rename(path.join(root, 'docs/method1.md'), path.join(root, 'docs/archive/method1.md'));

  const result = await runCli(['--root', root, 'brief', 'project-1']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /docs\/std1\.md/);
  assert.match(result.stdout, /docs\/method2\.md/);
  assert.doesNotMatch(result.stdout, /docs\/archive\/(std2|method1)\.md/);
});

test('find filters by type, project, where clauses, text, and handles intersections', async () => {
  const root = await createFixture();
  try {
    // 按 type
    const resType = await runCli(['--root', root, 'find', '--type', 'standard']);
    assert.equal(resType.code, 0);
    assert.ok(resType.stdout.includes('std-1'));
    assert.ok(resType.stdout.includes('std-2'));
    assert.ok(resType.stdout.includes('共 2 个对象'));

    // 按 project (ID 或 title)
    const resProj = await runCli(['--root', root, 'find', '--project', 'Alpha项目']);
    assert.equal(resProj.code, 0);
    assert.ok(resProj.stdout.includes('std-1'));
    assert.ok(!resProj.stdout.includes('std-2'));

    // 按 where (单值与数组)
    const resWhere = await runCli(['--root', root, 'find', '--where', 'progress=实施中']);
    assert.equal(resWhere.code, 0);
    assert.ok(resWhere.stdout.includes('work-1'));
    assert.ok(!resWhere.stdout.includes('work-2'));

    const resWhereList = await runCli(['--root', root, 'find', '--where', 'applies_to=cap-1']);
    assert.equal(resWhereList.code, 0);
    assert.ok(resWhereList.stdout.includes('std-2'));

    // 交集过滤
    const resMulti = await runCli([
      '--root', root, 'find',
      '--type', 'requirement',
      '--where', 'status=待澄清',
      '--where', 'destination=进产品'
    ]);
    assert.equal(resMulti.code, 0);
    assert.ok(resMulti.stdout.includes('req-2'));
    assert.ok(!resMulti.stdout.includes('req-1'));
    assert.ok(!resMulti.stdout.includes('req-3'));

    // 文本搜索 (title 或 body)
    const resText = await runCli(['--root', root, 'find', '排障正文']);
    assert.equal(resText.code, 0);
    assert.ok(resText.stdout.includes('method-2'));

    // 无条件时报错
    const resNoCond = await runCli(['--root', root, 'find']);
    assert.equal(resNoCond.code, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('around traverses relations with outgoing/incoming direction and path resolution', async () => {
  const root = await createFixture();
  try {
    // 以 ID 查询
    const resId = await runCli(['--root', root, 'around', 'cap-1']);
    assert.equal(resId.code, 0);
    assert.ok(resId.stdout.includes('所属项目 (1)'));
    assert.ok(resId.stdout.includes('适用内容 · 规范 (1)'));
    assert.ok(resId.stdout.includes('相关工作 · 工作 (1)'));

    // 以 .md 路径解析
    const resPath = await runCli(['--root', root, 'around', 'docs/cap1.md']);
    assert.equal(resPath.code, 0);
    assert.ok(resPath.stdout.includes('project-1'));

    // 带 --direction outgoing
    const resOut = await runCli(['--root', root, 'around', 'cap-1', '--direction', 'outgoing']);
    assert.equal(resOut.code, 0);
    assert.ok(resOut.stdout.includes('所属项目 (1)'));
    assert.ok(!resOut.stdout.includes('适用内容 · 规范'));

    // 带 --direction incoming
    const resIn = await runCli(['--root', root, 'around', 'cap-1', '--direction', 'incoming']);
    assert.equal(resIn.code, 0);
    assert.ok(!resIn.stdout.includes('所属项目'));
    assert.ok(resIn.stdout.includes('适用内容 · 规范 (1)'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('get displays path and properties', async () => {
  const root = await createFixture();
  try {
    const res = await runCli(['--root', root, 'get', 'method-1']);
    assert.equal(res.code, 0);
    assert.ok(res.stdout.includes('路径: docs/method1.md'));
    assert.ok(res.stdout.includes('ontology_id: method-1'));
    assert.ok(res.stdout.includes('use_when: 准备发版时'));

    // 用 .md 路径
    const resByPath = await runCli(['--root', root, 'get', 'docs/method1.md']);
    assert.equal(resByPath.code, 0);
    assert.ok(resByPath.stdout.includes('ontology_id: method-1'));

    // 不存在的对象报错
    const resMissing = await runCli(['--root', root, 'get', 'not-exist']);
    assert.equal(resMissing.code, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('check returns exit code 1 on issues and exit code 0 when clean', async () => {
  const root = await createFixture();
  try {
    // 全库 check，包含 bad.md，退出码 1
    const resAll = await runCli(['--root', root, 'check']);
    assert.equal(resAll.code, 1);
    assert.ok(resAll.stdout.includes('docs/bad.md'));
    assert.ok(resAll.stdout.includes('YAML 解析失败'));

    // 只检查有问题的路径
    const resBad = await runCli(['--root', root, 'check', path.join(root, 'docs/bad.md')]);
    assert.equal(resBad.code, 1);
    assert.ok(resBad.stdout.includes('docs/bad.md'));

    // 检查干净的文件
    const resClean = await runCli(['--root', root, 'check', path.join(root, 'docs/proj1.md')]);
    assert.equal(resClean.code, 0);
    assert.ok(resClean.stdout.includes('无问题'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('root source resolves from --root, config file, or fails with error', async () => {
  const root = await createFixture();
  const tmpHome = await mkdtemp(path.join(tmpdir(), 'home-cli-'));
  try {
    // 1. 无 --root 且无 config 文件：报错
    const resFail = await runCli(['get', 'project-1'], tmpHome);
    assert.equal(resFail.code, 1);
    assert.ok(resFail.stderr.includes('未指定 InfoHub 根目录'));

    // 2. 写入 config 文件：成功读取
    await mkdir(path.join(tmpHome, '.config', 'infohub'), { recursive: true });
    await writeFile(
      path.join(tmpHome, '.config', 'infohub', 'config.json'),
      JSON.stringify({ repositories: [{ root, repository: 'fixture' }] }),
      'utf8'
    );
    const resConfig = await runCli(['get', 'project-1'], tmpHome);
    assert.equal(resConfig.code, 0);
    assert.ok(resConfig.stdout.includes('ontology_id: project-1'));

    // 3. --root 覆盖 config
    const resRoot = await runCli(['--root', root, 'get', 'project-1'], tmpHome);
    assert.equal(resRoot.code, 0);
    assert.ok(resRoot.stdout.includes('ontology_id: project-1'));
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(tmpHome, { recursive: true, force: true });
  }
});

test('desktop queries share find semantics and expose issues without parsing text output', async () => {
  const root = await createFixture();
  try {
    const args = ['--root', root, 'find', '--type', 'work_item', '--where-not', 'progress=已交付', '--where-not', 'progress=已取消'];
    const plain = await runCli(args);
    const result = await runCli([...args, '--json']);
    assert.equal(result.code, 0);
    const snapshot = JSON.parse(result.stdout);
    assert.equal(snapshot.version, 1);
    assert.deepEqual(snapshot.objects.map(o => o.id), ['work-1', 'work-2']);
    assert.ok(plain.stdout.includes(`共 ${snapshot.objects.length} 个对象`));
    assert.equal(snapshot.objects[0].frontmatter.progress, '实施中');
    assert.ok(snapshot.issues.some(issue => issue.path === 'docs/bad.md'));
    const nonempty = JSON.parse((await runCli(['--root', root, 'find', '--has', 'use_when', '--json'])).stdout);
    assert.deepEqual(nonempty.objects.map(o => o.path), ['docs/method1.md', 'docs/std1.md']);
    await rm(path.join(root, 'docs', 'method1.md'));
    await rm(path.join(root, 'docs', 'std1.md'));
    assert.deepEqual(JSON.parse((await runCli(['--root', root, 'find', '--has', 'use_when', '--json'])).stdout).objects, []);
    assert.equal((await runCli(['--root', root, 'find', '--typo', '--json'])).code, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('overview groups open non-archived requirements by module and reloads changed documents', async () => {
  const root = await createFixture();
  const home = await mkdtemp(path.join(tmpdir(), 'home-overview-'));
  try {
    const result = await runCli(['--root', root, 'overview'], home);
    assert.equal(result.code, 0);
    const overview = JSON.parse(result.stdout);
    const found = JSON.parse((await runCli(['--root', root, 'find', '--type', 'requirement', '--json'], home)).stdout);
    assert.equal(overview.version, 4);
    assert.deepEqual(Object.keys(overview).sort(), ['issues', 'projects', 'references', 'version']);
    assert.deepEqual(overview.projects.map(project => project.totalCount), [4, 0]);
    assert.deepEqual(Object.keys(overview.projects[0].statusCounts), ['待澄清', '已明确', '搁置']);
    const alphaReqs = overview.projects[0].modules.flatMap(group => group.requirements);
    assert.deepEqual(alphaReqs.map(item => item.id), ['req-2', 'req-1', 'req-3', 'req-4']);
    assert.deepEqual(overview.issues, found.issues);
    await rm(path.join(root, 'docs', 'work2.md'));
    await rm(path.join(root, 'docs', 'cap1.md'));
    const changed = JSON.parse((await runCli(['--root', root, 'overview'], home)).stdout);
    assert.equal(Object.hasOwn(changed.references, 'work-2'), false);
    assert.equal(Object.hasOwn(changed.references, 'cap-1'), false);
    assert.deepEqual(changed.references['work-1'], { title: '重构引擎', path: 'docs/work1.md' });
    assert.ok(changed.issues.some(issue => issue.path === 'docs/bad.md'));
    await rm(path.join(root, 'docs', 'req1.md'));
    const reloaded = JSON.parse((await runCli(['--root', root, 'overview'], home)).stdout);
    assert.deepEqual(reloaded.projects[0].modules.flatMap(group => group.requirements).map(item => item.id), ['req-2', 'req-3', 'req-4']);
    assert.equal(Object.hasOwn(reloaded.references, 'req-1'), false);
    assert.equal((await runCli(['--root', root, 'overview', '--typo'], home)).code, 1);
  } finally {
    await Promise.all([root, home].map(p => rm(p, { recursive: true, force: true })));
  }
});

test('brief and overview support 待决策 alongside 待澄清 when enabled by the vault model', async t => {
  const root = await createFixture();
  const home = await mkdtemp(path.join(tmpdir(), 'home-decision-'));
  t.after(() => Promise.all([root, home].map(p => rm(p, { recursive: true, force: true }))));

  const modelPath = path.join(root, 'ontology', 'ontology.json');
  const model = JSON.parse(await readFile(modelPath, 'utf8'));
  model.objectTypes.requirement.properties.status.values = ['待澄清', '待决策', '已明确', '已满足', '搁置', '不做'];
  await writeFile(modelPath, JSON.stringify(model, null, 2), 'utf8');

  await writeFile(
    path.join(root, 'docs', 'req-decision.md'),
    '---\nontology_id: "req-decision"\nontology_type: "requirement"\ntitle: "是否纳入多域迁移"\nproject_id: "project-1"\nstatus: "待决策"\nupdated: "2026-12-16"\n---\n# 是否纳入多域迁移\n',
    'utf8',
  );
  await writeFile(
    path.join(root, 'docs', 'req-decision-custom.md'),
    '---\nontology_id: "req-decision-custom"\nontology_type: "requirement"\ntitle: "交付侧待决策"\nproject_id: "project-1"\nstatus: "待决策"\ndestination: "交付侧定制"\nupdated: "2026-12-16"\n---\n# 交付侧待决策\n',
    'utf8',
  );
  await writeFile(
    path.join(root, 'docs', 'archive', 'req-decision-archived.md'),
    '---\nontology_id: "req-decision-archived"\nontology_type: "requirement"\ntitle: "已归档待决策"\nproject_id: "project-1"\nstatus: "待决策"\nupdated: "2026-12-16"\n---\n# 已归档待决策\n',
    'utf8',
  );

  const brief = await runCli(['--root', root, 'brief', 'project-1'], home);
  assert.equal(brief.code, 0);
  assert.ok(brief.stdout.includes('是否纳入多域迁移 [待决策] — docs/req-decision.md'));
  assert.ok(brief.stdout.includes('导出报表 [待澄清] — docs/req1.md'));
  assert.ok(!brief.stdout.includes('交付侧待决策'));
  assert.ok(!brief.stdout.includes('已归档待决策'));
  assert.ok(!brief.stdout.includes('已明确需求'));

  const ov = await runCli(['--root', root, 'overview'], home);
  assert.equal(ov.code, 0);
  const parsed = JSON.parse(ov.stdout);
  assert.deepEqual(Object.keys(parsed.projects[0].statusCounts), ['待澄清', '待决策', '已明确', '搁置']);
  assert.deepEqual(parsed.projects[0].statusCounts, { 待澄清: 3, 待决策: 2, 已明确: 1, 搁置: 0 });
  const reqOrder = parsed.projects[0].modules.flatMap(g => g.requirements).map(r => r.status);
  assert.deepEqual(reqOrder, ['待澄清', '待澄清', '待澄清', '待决策', '待决策', '已明确']);
});

test('check resolves cwd-relative and absolute paths and rejects missing, outside or unmodeled paths', async t => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const bad = path.join(root, 'docs/bad.md');
  for (const input of [bad, path.relative(process.cwd(), bad)]) {
    const result = await runCli(['--root', root, 'check', input]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /YAML 解析失败/);
  }
  await writeFile(path.join(root, 'outside.md'), '# outside model');
  for (const input of [path.join(root, 'missing.md'), import.meta.filename]) {
    const result = await runCli(['--root', root, 'check', input]);
    assert.equal(result.code, 1);
    assert.ok(result.stderr);
    assert.ok(!result.stdout.includes('无问题'));
  }
  const outside = await runCli(['--root', root, 'check', path.join(root, 'outside.md')]);
  assert.equal(outside.code, 1); assert.match(outside.stderr, /不在模型目录里/);
  const model = await runCli(['--root', root, 'check', path.join(root, 'ontology/ontology.json')]);
  assert.equal(model.code, 1);
  assert.match(model.stdout, /docs\/bad.md/);
});

test('brief includes every nonterminal work item without requirement links while overview stays requirements-only', async t => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'docs/ready.md'), '---\nontology_id: ready\nontology_type: work_item\ntitle: Ready work\nproject_id: project-1\nprogress: 未开始\n---\n');
  const brief = await runCli(['--root', root, 'brief', 'project-1']);
  const overview = JSON.parse((await runCli(['--root', root, 'overview'])).stdout);
  assert.match(brief.stdout, /Ready work/);
  assert.deepEqual(Object.keys(overview).sort(), ['issues', 'projects', 'references', 'version']);
  assert.equal(overview.projects.flatMap(project => project.modules.flatMap(group => group.requirements)).some(o => o.id === 'ready'), false);
});

test('subprocess flushes large UTF-8 JSON to a pipe before exit', async t => {
  const { spawn } = await import('node:child_process');
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const title = '完整中文输出'.repeat(30000);
  await writeFile(path.join(root, 'docs/large.md'), `---\nontology_id: large\nontology_type: project\ntitle: ${title}\n---\n`);
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'infohub.mjs'), '--root', root, 'overview']);
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  assert.equal(code, 0, stderr);
  const bytes = Buffer.concat(chunks);
  assert.ok(bytes.length > 65536);
  const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  assert.equal(result.projects.find(o => o.id === 'large').title, title);
});

test('configured links cover CLI text/JSON, brief annotations, and overview requirements', async t => {
  const root = await createFixture(), home = await mkdtemp(path.join(tmpdir(), 'links-home-'));
  t.after(() => Promise.all([root, home].map(p => rm(p, { recursive: true, force: true }))));
  await mkdir(path.join(home, '.config/infohub'), { recursive: true });
  await writeFile(path.join(home, '.config/infohub/config.json'), JSON.stringify({ repositories: [{ root, repository: 'fixture', webUrl: 'https://infohub.example.test/' }] }));
  await writeAnnotation(root, '2026-11-09-00000001', { target: 'work-1', author: 'alice', via: 'web', content: '给 Agent' });
  await writeAnnotation(root, '2026-11-09-00000002', { target: 'work-1', author: 'bob', via: 'web', content: '另一个用户' });
  for (const args of [['find', '--type', 'project'], ['get', 'project-1'], ['around', 'work-1']]) {
    const result = await runCli(args, home); assert.equal(result.code, 0); assert.match(result.stdout, /https:\/\/infohub.example.test\/o\/project-1/);
    const snapshot = JSON.parse((await runCli([...args, '--json'], home)).stdout);
    const object = snapshot.object || snapshot.objects?.find(o => o.id === 'project-1') || snapshot.groups.flatMap(g => g.objects).find(o => o.id === 'project-1');
    assert.equal(object.url, 'https://infohub.example.test/o/project-1');
  }
  const brief = await runCli(['brief', 'project-1'], home);
  assert.match(brief.stdout, /重构引擎：2 条批注；给 Agent — docs\/work1.md — https:\/\/infohub.example.test\/o\/work-1/);
  assert.match(brief.stdout, /核心计算能力：1 条批注/);
  const overview = JSON.parse((await runCli(['overview'], home)).stdout);
  const req = overview.projects[0].modules[0].requirements.find(item => item.id === 'req-1');
  assert.equal(req.url, 'https://infohub.example.test/o/req-1');
  assert.equal(overview.references['work-1'].url, 'https://infohub.example.test/o/work-1');
  const broken = path.join(root, annotationPath('2026-11-09-00000004'));
  await writeFile(broken, '---\ntarget: work-1\nauthor: agent\ncreated: 2026-02-30\n---\nbad\n');
  const checked = await runCli(['check', broken], home); assert.equal(checked.code, 1); assert.match(checked.stdout, /批注文件无效.*created/);
});

test('an Agent writes, finds and deletes annotations outside the document, which stays untouched', async t => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const doc = path.join(root, 'docs/work1.md'), original = await readFile(doc, 'utf8');
  const missing = await runCli(['--root', root, 'annotate', 'work-1', '--author', 'agent', '--quote', '不存在的句子', '内容']);
  assert.equal(missing.code, 1); assert.match(missing.stderr, /找不到/);
  const anonymous = await runCli(['--root', root, 'annotate', 'work-1', '内容']);
  assert.equal(anonymous.code, 1); assert.match(anonymous.stderr, /--author/);
  const quote = original.split('\n').find(line => line.startsWith('#'));
  const written = await runCli(['--root', root, 'annotate', 'docs/work1.md', '--author', '某线主控', '--quote', quote, '这里与现实不符']);
  assert.equal(written.code, 0, written.stderr);
  const id = written.stdout.match(/已写批注 (\S+):/)[1];
  assert.equal(await readFile(doc, 'utf8'), original);
  const file = await readFile(path.join(root, annotationPath(id)), 'utf8');
  assert.match(file, /target: work-1/); assert.doesNotMatch(file, /via:/);

  const listed = await runCli(['--root', root, 'annotations', 'project-1']);
  assert.match(listed.stdout, new RegExp(`${id}  某线主控 .*「${quote}」`)); assert.match(listed.stdout, /这里与现实不符/);
  assert.match((await runCli(['--root', root, 'get', 'work-1'])).stdout, /批注 \(1\):[\s\S]*这里与现实不符/);
  assert.match((await runCli(['--root', root, 'around', 'work-1'])).stdout, /起点上的批注 \(1\)/);
  const reminded = await runCli(['--root', root, 'check', doc]);
  assert.equal(reminded.code, 0); assert.match(reminded.stdout, /还有 1 条批注待处理[\s\S]*这里与现实不符/);

  await writeFile(doc, original.replace(quote, '# 改过的标题'));
  assert.match((await runCli(['--root', root, 'annotations', 'work-1'])).stdout, /原文已找不到/);
  assert.equal((await runCli(['--root', root, 'annotations', 'delete', id])).code, 0);
  assert.equal((await runCli(['--root', root, 'annotations', 'work-1'])).stdout, '没有批注');
});

test('configured plugins receive the public API at the command, brief/check and property hooks', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'infohub-plugin-'));
  const root = await createFixture();
  t.after(() => rm(home, { recursive: true, force: true }));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = path.join(home, '.config/infohub/config.json');
  const module = path.join(home, 'first plugin.mjs');
  const activity = path.join(home, 'calls.json');
  const doc = path.join(root, 'docs/proj1.md');
  const other = path.join(root, 'docs/proj2.md');
  const model = path.join(root, 'ontology/ontology.json');
  await mkdir(path.dirname(config), { recursive: true });
  const writeConfig = plugins => writeFile(config, JSON.stringify({ repositories: [{ root, repository: 'fixture' }], plugins }));
  await writeFile(module, `
    export default {
      commands: { audit: { help: ' <id> Audit the workspace', async run({ args, repositories, local }, api) {
        const objects = await api.loadObjects(local.root);
        console.log(JSON.stringify({ keys: Object.keys(api).sort(), runtime: Object.keys(api.runtime).sort(),
          root: repositories[0].root, scope: repositories.length, configured: api.repositories, dataDir: api.dataDir,
          known: objects.some(object => object.id === args[0]),
          active: objects.filter(api.isActiveWork).map(object => object.id),
          utilities: ['findExecutable','isProcessAlive','lease','readJson','writeJson'].every(name => typeof api[name] === 'function') }));
        return 7;
      } } },
      async onBriefOrCheck(context, api) {
        const file = ${JSON.stringify(activity)};
        const calls = await api.readJson(file, []);
        await api.writeJson(file, [...calls, context]);
      },
      validateProperties({ path, type, properties }, api) {
        if (!api.runtime.cli) throw Error('missing API');
        return properties.accepted === true ? [] : [type + ' rejected ' + path];
      }
    };
  `);
  await writeFile(doc, (await readFile(doc, 'utf8')).replace('---\n#', 'plugins: {example: {accepted: false}, other: {list: [1, {x: true}]}}\n---\n#'));
  const disabled = await runCli(['--root', root, 'check', doc], home);
  assert.equal(disabled.code, 0, disabled.stderr + disabled.stdout);
  await assert.rejects(readFile(path.join(home, '.config/infohub/plugins')), { code: 'ENOENT' });
  assert.doesNotMatch((await runCli(['help'], home)).stdout, /Audit the workspace/);
  await writeConfig({ example: module });
  const help = await runCli(['help'], home);
  assert.match(help.stdout, /audit <id> Audit the workspace/);
  const command = await runCli(['audit', 'project-1'], home);
  assert.equal(command.code, 7, command.stderr);
  const api = JSON.parse(command.stdout);
  assert.deepEqual(api.keys, ['dataDir', 'findExecutable', 'isActiveWork', 'isProcessAlive', 'lease', 'loadObjects', 'readJson', 'repositories', 'runtime', 'writeJson']);
  assert.deepEqual(api.runtime, ['cli', 'node']);
  assert.equal(api.dataDir, path.join(home, '.config/infohub/plugins/example'));
  assert.equal(api.root, await realpath(root));
  assert.equal(api.known && api.utilities && api.active.includes('work-1'), true);
  assert.equal((await runCli(['brief', 'project-1'], home)).code, 0);
  assert.equal((await runCli(['check', other], home)).code, 0);
  const invalid = await runCli(['check', doc], home);
  assert.equal(invalid.code, 1);
  assert.match(invalid.stdout, /docs\/proj1\.md：project rejected docs\/proj1\.md/);
  const fullByModel = await runCli(['check', model], home);
  assert.match(fullByModel.stdout, /project rejected docs\/proj1\.md/);
  const calls = JSON.parse(await readFile(activity, 'utf8'));
  assert.deepEqual(calls, Array(4).fill({ repositories: [{ root }] }));
  const get = await runCli(['get', 'project-1', '--json'], home);
  assert.deepEqual(JSON.parse(get.stdout).object.frontmatter.plugins.other, { list: [1, { x: true }] });
  assert.match((await runCli(['get', 'project-1'], home)).stdout, /"other":\{"list":\[1,\{"x":true\}\]\}/);
  const personalRoot = path.join(home, 'personal');
  await mkdir(path.join(personalRoot, 'ontology'), { recursive: true });
  await mkdir(path.join(personalRoot, 'docs'));
  await copyFile(model, path.join(personalRoot, 'ontology/ontology.json'));
  const personalDoc = path.join(personalRoot, 'docs/project.md');
  await writeFile(personalDoc, '---\nontology_id: "personal-project"\nontology_type: "project"\ntitle: "Personal"\n---\n');
  await writeFile(config, JSON.stringify({
    repositories: [{ root, repository: 'fixture' }, { root: personalRoot, repository: 'personal', personal: true }],
    plugins: { example: module },
  }));
  const scoped = JSON.parse((await runCli(['--root', root, 'audit', 'project-1'], home)).stdout);
  assert.equal(scoped.scope, 1);
  const repositories = [{ root }, { root: personalRoot }];
  assert.deepEqual(scoped.configured, repositories);
  assert.equal((await runCli(['--root', root, 'brief', 'project-1'], home)).code, 0);
  assert.match((await runCli(['check', doc, personalDoc], home)).stdout, /project rejected docs\/proj1\.md/);
  const both = JSON.parse(await readFile(activity, 'utf8'));
  assert.deepEqual(both, [...calls, { repositories }, { repositories }]);
  await writeConfig({ example: module, other: module });
  assert.match((await runCli(['help'], home)).stderr, /配置错误.*audit.*已存在/);
  await writeFile(module + '.mjs', 'export default {commands: {brief: {}}};');
  await writeConfig({ example: module + '.mjs' });
  assert.match((await runCli(['help'], home)).stderr, /配置错误.*brief.*已存在/);
});

test('around excludes archived requirements and work items by default and lists them with --include-archived', async t => {
  const root = await createFixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, 'docs', 'archive', 'req-archived.md'),
    '---\nontology_id: "req-archived"\nontology_type: "requirement"\ntitle: "归档需求"\nproject_id: "project-1"\nstatus: "已满足"\ntargets:\n  - "cap-1"\n---\n',
    'utf8'
  );
  await writeFile(
    path.join(root, 'docs', 'archive', 'work-archived.md'),
    '---\nontology_id: "work-archived"\nontology_type: "work_item"\ntitle: "归档工作"\nproject_id: "project-1"\nprogress: "已交付"\ntargets:\n  - "cap-1"\n---\n',
    'utf8'
  );

  const defaultText = await runCli(['--root', root, 'around', 'cap-1']);
  assert.equal(defaultText.code, 0);
  assert.ok(defaultText.stdout.includes('work-1'));
  assert.ok(!defaultText.stdout.includes('req-archived'));
  assert.ok(!defaultText.stdout.includes('work-archived'));

  const withArchivedText = await runCli(['--root', root, 'around', 'cap-1', '--include-archived']);
  assert.equal(withArchivedText.code, 0);
  assert.ok(withArchivedText.stdout.includes('req-archived'));
  assert.ok(withArchivedText.stdout.includes('work-archived'));

  const defaultJson = JSON.parse((await runCli(['--root', root, 'around', 'cap-1', '--json'])).stdout);
  assert.equal(defaultJson.version, 1);
  assert.deepEqual(defaultJson.groups.filter(g => g.relation === 'targets').map(g => [g.type, g.objects.map(o => o.id)]), [
    ['requirement', []],
    ['work_item', ['work-1']]
  ]);

  const withArchivedJson = JSON.parse((await runCli(['--root', root, 'around', 'cap-1', '--include-archived', '--json'])).stdout);
  assert.equal(withArchivedJson.version, 1);
  assert.deepEqual(withArchivedJson.groups.filter(g => g.relation === 'targets').map(g => [g.type, g.objects.map(o => o.id)]), [
    ['requirement', ['req-archived']],
    ['work_item', ['work-archived', 'work-1']]
  ]);
});

test('check prints local rules and adjacent capabilities without changing exit code', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'infohub-cap-hint-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'ontology'), { recursive: true });
  await mkdir(path.join(root, 'docs'), { recursive: true });
  const schema = structuredClone(testModel);
  schema.objectTypes.capability.properties.depends_on = { type: 'id-list', required: false };
  schema.relations.depends_on = {
    sourceTypes: ['capability'], sourceField: 'depends_on',
    targetTypes: ['capability'], targetField: 'ontology_id',
    cardinality: 'many-to-many',
    outgoingLabel: '依赖的能力', incomingLabel: '被哪些能力依赖'
  };
  await writeFile(path.join(root, 'ontology', 'ontology.json'), JSON.stringify(schema, null, 2), 'utf8');
  await writeFile(path.join(root, 'docs', 'proj.md'), '---\nontology_id: "proj-1"\nontology_type: "project"\ntitle: "项目"\n---\n', 'utf8');
  await writeFile(path.join(root, 'docs', 'cap-a.md'), '---\nontology_id: "cap-a"\nontology_type: "capability"\ntitle: "底层能力"\nproject_id: "proj-1"\n---\n', 'utf8');
  await writeFile(path.join(root, 'docs', 'cap-b.md'), '---\nontology_id: "cap-b"\nontology_type: "capability"\ntitle: "核心能力"\nproject_id: "proj-1"\ndepends_on:\n  - "cap-a"\n---\n', 'utf8');
  await writeFile(path.join(root, 'docs', 'cap-c.md'), '---\nontology_id: "cap-c"\nontology_type: "capability"\ntitle: "上层能力"\nproject_id: "proj-1"\ndepends_on:\n  - "cap-b"\n---\n', 'utf8');
  await writeFile(path.join(root, 'docs', 'work.md'), '---\nontology_id: "work-1"\nontology_type: "work_item"\ntitle: "普通工作"\nproject_id: "proj-1"\nprogress: "实施中"\n---\n', 'utf8');

  const capClean = await runCli(['--root', root, 'check', path.join(root, 'docs', 'cap-b.md')]);
  assert.equal(capClean.code, 0);
  assert.ok(capClean.stdout.includes('无问题'));
  assert.ok(capClean.stdout.includes('本库对象类与写法.md#写能力页前的自查'));
  assert.ok(capClean.stdout.includes('底层能力 — docs/cap-a.md'));
  assert.ok(capClean.stdout.includes('上层能力 — docs/cap-c.md'));

  const nonCap = await runCli(['--root', root, 'check', path.join(root, 'docs', 'work.md')]);
  assert.equal(nonCap.code, 0);
  assert.ok(nonCap.stdout.includes('无问题'));
  assert.ok(!nonCap.stdout.includes('写能力页前的自查'));
  assert.ok(!nonCap.stdout.includes('改文档前通读'));

  const project = await runCli(['--root', root, 'check', path.join(root, 'docs', 'proj.md')]);
  assert.equal(project.code, 0);
  assert.ok(project.stdout.includes('本库对象类与写法.md#改文档前通读'));
  assert.ok(!project.stdout.includes('写能力页前的自查'));

  await writeFile(path.join(root, 'docs', 'cap-b.md'), '---\nontology_id: "cap-b"\nontology_type: "capability"\ntitle: "核心能力"\nproject_id: "proj-1"\ndepends_on:\n  - "cap-a"\n  - "cap-missing"\n---\n', 'utf8');
  const capBroken = await runCli(['--root', root, 'check', path.join(root, 'docs', 'cap-b.md')]);
  assert.equal(capBroken.code, 1);
  assert.ok(capBroken.stdout.includes('共 1 个问题'));
  assert.ok(capBroken.stdout.includes('本库对象类与写法.md#写能力页前的自查'));
  assert.ok(capBroken.stdout.includes('底层能力 — docs/cap-a.md'));
  assert.ok(capBroken.stdout.includes('上层能力 — docs/cap-c.md'));
});
