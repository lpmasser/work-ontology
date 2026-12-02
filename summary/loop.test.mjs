import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { tick, setSubscription } from './loop.mjs';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-codexhost.mjs');
// 夹具有 shebang，但 Windows 不能直接执行 .mjs：一律交给 Node 启动。
const spawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => command === FAKE
  ? spawn(process.execPath, [FAKE, ...args], options)
  : spawn(command, args, options);
syncBuiltinESMExports();
const OWNER = '11111111-1111-1111-1111-111111111111';
const NEXT = '22222222-2222-2222-2222-222222222222';
const link = id => `codex://threads/${id}`;

async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'infohub-summary-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, 'vault'), host = path.join(home, 'host');
  await mkdir(path.join(root, 'ontology'), { recursive: true });
  await mkdir(path.join(root, 'docs'), { recursive: true });
  await mkdir(path.join(host, 'children'), { recursive: true });
  await writeFile(path.join(root, 'ontology/ontology.json'), JSON.stringify({
    folders: ['docs'], primaryKey: 'ontology_id',
    properties: { ontology_id: { type: 'text', required: true }, ontology_type: { type: 'text', required: true }, title: { type: 'text', required: true } },
    objectTypes: { work_item: { label: '工作', properties: { progress: { type: 'text', required: true }, owner_thread: { type: 'text', required: false } } } },
    relations: {}
  }));
  const before = process.env.FAKE_CODEXHOST_DIR;
  process.env.FAKE_CODEXHOST_DIR = host;
  t.after(() => { if (before === undefined) delete process.env.FAKE_CODEXHOST_DIR; else process.env.FAKE_CODEXHOST_DIR = before; });
  const put = (name, value) => writeFile(path.join(host, name), JSON.stringify(value));
  return {
    root,
    work: (id, owner, progress = '实施中') => writeFile(path.join(root, `docs/${id}.md`), `---\nontology_id: "${id}"\nontology_type: "work_item"\ntitle: "${id} 的标题"\nprogress: "${progress}"\n${owner ? `owner_thread: "${link(owner)}"\n` : ''}---\n`),
    children: (owner, threads) => put(`children/${owner}.json`, { threads, nextCursor: null }),
    watches: ids => put('watches.json', { watches: ids.map(threadId => ({ threadId, state: 'watching' })) }),
    busy: ids => put('busy.json', ids),
    fail: ids => put('fail.json', ids),
    sent: async () => (await readFile(path.join(host, 'sent.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line)),
  };
}

const at = minutes => new Date(Date.parse('2026-11-23T01:00:00.000Z') + minutes * 60_000);

test('an owner of several works gets one summary, only for actionable changes, and is retried when busy', async t => {
  const f = await fixture(t);
  await f.work('w-old', OWNER);
  await f.children(OWNER, [{ threadId: 'e1', title: '执行者', status: 'running' }]);
  await f.watches(['e1']);
  // 第一次在这台机器上跑：已有的工作只记下现状，不叫醒任何人。
  let state = await tick(f.root, FAKE, {}, at(0));
  assert.deepEqual(await f.sent(), []);

  // 同一个负责会话又接了两件：马上告诉它一次，一份消息里列出它负责的全部。
  await f.work('w-a', OWNER);
  await f.work('w-b', OWNER);
  state = await tick(f.root, FAKE, state, at(1));
  let sent = await f.sent();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].threadId, OWNER);
  assert.match(sent[0].message, /新订上的：`w-a`、`w-b`/);
  assert.match(sent[0].message, /w-old 的标题 `w-old`/);

  // 在跑的会话停了、个数变成 0：不是要它处理的事，不发（2026-11-23 待命的线收到三份“0 个在跑”）。
  await f.children(OWNER, [{ threadId: 'e1', title: '执行者', status: 'completed', updatedAt: at(10).toISOString() }]);
  state = await tick(f.root, FAKE, state, at(17));
  assert.equal((await f.sent()).length, 1);

  // 出现一个在跑却没人等的会话：到点发一份；对方忙就下一分钟再试。
  await f.children(OWNER, [{ threadId: 'e2', title: '没人等', status: 'running' }]);
  await f.watches([]);
  await f.busy([OWNER]);
  state = await tick(f.root, FAKE, state, at(33));
  assert.equal(state.pending, true);
  assert.equal((await f.sent()).length, 1);
  await f.busy([]);
  state = await tick(f.root, FAKE, state, at(34));
  sent = await f.sent();
  assert.equal(sent.length, 2);
  assert.match(sent[1].message, /没人挂 watch 等着的：〔没人等〕codex:\/\/threads\/e2/);
  // 情况没变，下一个十五分钟不重复发；只改进度也不让同一件没人等的事重复叫醒。
  await f.work('w-a', OWNER, '待验证');
  state = await tick(f.root, FAKE, state, at(50));
  assert.equal((await f.sent()).length, 2);
});

test('an opted-out owner gets nothing', async t => {
  const f = await fixture(t);
  await f.work('w1', OWNER);
  let state = await tick(f.root, FAKE, {}, at(0));
  await setSubscription(f.root, { id: 'w1', owner: link(OWNER) }, false);
  await f.children(OWNER, [{ threadId: 'e1', title: '没人等', status: 'running' }]);
  state = await tick(f.root, FAKE, state, at(20));
  assert.deepEqual(await f.sent(), []);
});

test('a change of owner does not inherit the predecessor session list', async t => {
  const f = await fixture(t);
  await f.work('w1', OWNER);
  let state = await tick(f.root, FAKE, {}, at(0));
  await f.children(OWNER, [{ threadId: 'e1', title: '前任别的线', status: 'running' }]);

  await f.work('w1', NEXT);
  state = await tick(f.root, FAKE, state, at(1));
  const sent = await f.sent();
  assert.deepEqual(sent.map(item => item.threadId), [NEXT]);
  assert.match(sent[0].message, /新订上的：`w1`/);
  assert.match(sent[0].message, /你派出的会话：0 个在跑/);
  assert.doesNotMatch(sent[0].message, /前任别的线|codex:\/\/threads\/e1/);
});

test('a failed look does not consume the fact window, so a session stopped during it is still reported', async t => {
  const f = await fixture(t);
  await f.work('w1', OWNER);
  let state = await tick(f.root, FAKE, {}, at(0));
  await f.children(OWNER, [{ threadId: 's1', title: '失败窗口里停下', status: 'interrupted', updatedAt: at(14).toISOString() }]);
  await f.fail(['list']);
  state = await tick(f.root, FAKE, state, at(15));
  assert.deepEqual(await f.sent(), []);

  await f.fail([]);
  state = await tick(f.root, FAKE, state, at(16));
  const sent = await f.sent();
  assert.equal(sent.length, 1);
  assert.match(sent[0].message, /没做完就停了的：〔失败窗口里停下〕codex:\/\/threads\/s1（interrupted）/);
});
