import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseAnnotationFile, serializeAnnotation, locate, selectionContext, displayText, annotationPath, newAnnotationId, readAnnotationDir, annotatesDocument } from './annotations.mjs';
import { loadVault } from './vault.mjs';

const fields = { target: 'work_item-1', quote: '时间', prefix: '这里的', suffix: '不对', author: 'lpmasser', via: 'web', created: '2026-12-02T07:30:00.000Z', content: '应该是 11-06\n第二行' };

test('an annotation file round-trips through its one format', () => {
  const id = newAnnotationId(new Date('2026-12-02T01:00:00Z'));
  assert.match(id, /^2026-12-02-[0-9a-f]{8}$/);
  const { annotation, issues } = parseAnnotationFile(serializeAnnotation(fields), annotationPath(id));
  assert.deepEqual(issues, []);
  assert.deepEqual(annotation, { id, file: `.infohub/批注/${id}.md`, ...fields });
  const whole = parseAnnotationFile(serializeAnnotation({ ...fields, quote: undefined, via: undefined }), annotationPath(id)).annotation;
  assert.equal(whole.quote, null); assert.equal(whole.prefix, ''); assert.equal(whole.via, null);
});

test('invalid annotation files are reported with their path, never silently accepted', () => {
  const file = annotationPath('2026-12-02-aaaaaaaa');
  const bad = [
    ['no frontmatter', '内容'],
    ['missing target', serializeAnnotation({ ...fields, target: '' })],
    ['path escaping the vault', serializeAnnotation({ ...fields, target: '../a.md' })],
    ['multiline author', serializeAnnotation({ ...fields, author: 'a\nb' })],
    ['unknown via', serializeAnnotation({ ...fields }).replace('via: web', 'via: mail')],
    ['bad time', serializeAnnotation({ ...fields, created: '2026-12-02' })],
    ['empty content', serializeAnnotation({ ...fields }).replace(/---\n[^]*$/, '---\n\n')],
    ['unknown field', serializeAnnotation({ ...fields }).replace('author:', 'colour: red\nauthor:')],
  ];
  for (const [name, text] of bad) {
    const result = parseAnnotationFile(text, file);
    assert.equal(result.annotation, null, name);
    assert.equal(result.issues[0].path, file, name);
  }
  assert.equal(parseAnnotationFile(serializeAnnotation(fields), 'docs/a.md').annotation, null);
});

test('anchoring finds the quote by its context, and reports whole, ambiguous and missing honestly', () => {
  const text = displayText('\uFEFF---\r\nid: x\r\n---\r\n时间写在这里。这里的时间不对，那里的时间也不对。\r\n');
  const at = text.indexOf('这里的时间') + 3;
  const context = selectionContext(text, at, at + 2);
  assert.deepEqual(locate(text, context), { state: 'anchored', anchor: { from: at, to: at + 2 } });
  assert.deepEqual(locate(text, { quote: null }), { state: 'whole', anchor: null });
  assert.deepEqual(locate(text, { quote: '时间', prefix: '', suffix: '' }).state, 'ambiguous');
  assert.deepEqual(locate(text, { quote: '已删掉的句子' }), { state: 'missing', anchor: null });
  // Edits before the quote move the anchor instead of losing it.
  const edited = `新增一行\n${text}`;
  assert.deepEqual(locate(edited, context).anchor, { from: at + 5, to: at + 7 });
});

test('the vault resolves targets by object ID or path, locates them and keeps vanished targets', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'annotations-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'ontology'), { recursive: true });
  await mkdir(path.join(root, 'docs/moved'), { recursive: true });
  await mkdir(path.join(root, '.infohub/批注'), { recursive: true });
  await writeFile(path.join(root, 'ontology/ontology.json'), JSON.stringify({ folders: ['docs'], primaryKey: 'ontology_id', properties: { ontology_id: { type: 'text', required: true }, ontology_type: { type: 'text', required: true }, title: { type: 'text', required: true } }, objectTypes: { note: { label: '笔记', properties: {} } }, relations: {} }));
  await writeFile(path.join(root, 'docs/moved/a.md'), '---\nontology_id: note-1\nontology_type: note\ntitle: A\n---\n# A\n这里的时间不对\n');
  await writeFile(path.join(root, 'plain.md'), '没有属性头的文件\n');
  const write = (id, extra) => writeFile(path.join(root, annotationPath(id)), serializeAnnotation({ ...fields, via: undefined, ...extra }));
  await write('2026-12-02-00000001', { target: 'note-1' });
  await write('2026-12-02-00000002', { target: 'plain.md', quote: '属性头', prefix: '', suffix: '' });
  await write('2026-12-02-00000003', { target: 'docs/a.md' });
  await writeFile(path.join(root, annotationPath('2026-12-02-00000004')), 'broken');
  const { index } = await loadVault(root);
  const byId = Object.fromEntries(index.annotations.map(a => [a.id, a]));
  assert.equal(byId['2026-12-02-00000001'].docPath, 'docs/moved/a.md');
  assert.equal(byId['2026-12-02-00000001'].state, 'anchored');
  assert.equal(byId['2026-12-02-00000002'].docPath, 'plain.md');
  assert.equal(byId['2026-12-02-00000003'].state, 'no-target');
  assert.deepEqual(index.issues.map(issue => issue.path), ['.infohub/批注/2026-12-02-00000004.md']);
  const dir = await readAnnotationDir(root);
  assert.ok(annotatesDocument(dir.annotations[0], { path: 'docs/moved/a.md', objectId: 'note-1' }));
});
