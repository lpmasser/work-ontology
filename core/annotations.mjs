// Annotations live outside documents: one file per annotation under ANNOTATION_DIR
// of the vault that holds the annotated document. This module is the only owner of
// their format, validation and anchoring; CLI, sync and the Web service reuse it.
import { readdir, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import YAML from 'yaml';

export const ANNOTATION_DIR = '.infohub/批注';
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const CONTEXT = 32;

export function isISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = Date.parse(value);
  return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value;
}
export function annotationSummary(content, limit = 50) {
  const chars = [...content.replace(/\s+/g, ' ').trim()];
  return chars.slice(0, limit).join('') + (chars.length > limit ? '…' : '');
}

// The text annotations are anchored in: the whole file, BOM removed, newlines as LF.
// Offsets into it are UTF-16 indexes, the markdown editor's public coordinates.
export const displayText = text => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;

// Ontology documents: YAML frontmatter and body, read without reserializing.
export function inspectMarkdown(text, path) {
  const match = text.match(FRONTMATTER);
  let frontmatter = null;
  const issues = [];
  if (match) {
    try { frontmatter = YAML.parse(match[1]); }
    catch (error) { issues.push({ path, message: `YAML 解析失败: ${error.message}` }); }
  }
  return { frontmatter, body: match ? match[2] : text, issues };
}

export const annotationPath = id => `${ANNOTATION_DIR}/${id}.md`;
export const isAnnotationPath = relative => relative.startsWith(`${ANNOTATION_DIR}/`);
export const newAnnotationId = (now = new Date()) => `${now.toISOString().slice(0, 10)}-${randomBytes(4).toString('hex')}`;

export function documentObjectId(text) {
  const { frontmatter } = inspectMarkdown(text, '');
  const id = frontmatter && typeof frontmatter === 'object' ? frontmatter.ontology_id : null;
  return typeof id === 'string' && id.trim() ? id : null;
}

function validTargetPath(target) {
  return !target.startsWith('/') && !target.includes('\\') && target.split('/').every(part => part && part !== '.' && part !== '..');
}

export function parseAnnotationFile(text, relative) {
  const issue = message => ({ annotation: null, issues: [{ path: relative, message: `批注文件无效：${message}` }] });
  const id = path.posix.basename(relative, '.md');
  if (path.posix.dirname(relative) !== ANNOTATION_DIR || !relative.endsWith('.md') || !ID.test(id)) return issue(`须放在 ${ANNOTATION_DIR}/ 下，文件名由字母、数字和连字符组成`);
  const match = text.match(FRONTMATTER);
  if (!match) return issue('缺少 YAML 属性头');
  let fields;
  try { fields = YAML.parse(match[1]); } catch (error) { return issue(`YAML 解析失败: ${error.message}`); }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return issue('属性头必须是键值表');
  const { target, quote, prefix, suffix, author, via, created } = fields;
  const unknown = Object.keys(fields).filter(key => !['target', 'quote', 'prefix', 'suffix', 'author', 'via', 'created'].includes(key));
  if (unknown.length) return issue(`未知字段 ${unknown.join(', ')}`);
  if (typeof target !== 'string' || !target.trim() || !validTargetPath(target)) return issue('target 须是对象 ID 或库内相对路径');
  if (typeof author !== 'string' || !author.trim() || /[\r\n]/.test(author)) return issue('author 须是单行非空文字');
  if (via !== undefined && via !== 'web') return issue('via 只能是 web 或不写');
  if (typeof created !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(created) || !Number.isFinite(Date.parse(created))) return issue('created 须是 ISO 8601 时间');
  if (quote !== undefined && (typeof quote !== 'string' || !quote)) return issue('quote 须是非空文字');
  for (const [key, value] of [['prefix', prefix], ['suffix', suffix]]) {
    if (value !== undefined && (typeof value !== 'string' || quote === undefined)) return issue(`${key} 须是文字，且只能和 quote 一起写`);
  }
  const content = displayText(match[2]).trim();
  if (!content) return issue('正文（批注内容）为空');
  return {
    annotation: { id, file: relative, target, quote: quote ?? null, prefix: prefix ?? '', suffix: suffix ?? '', author, via: via ?? null, created, content },
    issues: [],
  };
}

export function serializeAnnotation({ target, quote, prefix, suffix, author, via, created, content }) {
  const fields = { target, ...(quote ? { quote, prefix: prefix || undefined, suffix: suffix || undefined } : {}), author, ...(via ? { via } : {}), created };
  return `---\n${YAML.stringify(JSON.parse(JSON.stringify(fields)), { lineWidth: 0 })}---\n${content.trim()}\n`;
}

// Context around a selection, as stored with a new annotation.
export function selectionContext(text, from, to) {
  return { quote: text.slice(from, to), prefix: text.slice(Math.max(0, from - CONTEXT), from), suffix: text.slice(to, to + CONTEXT) };
}

function commonSuffix(a, b) { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; }
function commonPrefix(a, b) { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; }

// state: whole (no quote), anchored, ambiguous (several equally good places), missing.
export function locate(text, { quote, prefix = '', suffix = '' }) {
  if (!quote) return { state: 'whole', anchor: null };
  const hits = [];
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) hits.push(at);
  if (!hits.length) return { state: 'missing', anchor: null };
  const scored = hits.map(at => ({
    at, score: commonSuffix(text.slice(Math.max(0, at - prefix.length), at), prefix)
      + commonPrefix(text.slice(at + quote.length, at + quote.length + suffix.length), suffix),
  })).sort((a, b) => b.score - a.score);
  if (scored.length > 1 && scored[0].score === scored[1].score) return { state: 'ambiguous', anchor: null };
  return { state: 'anchored', anchor: { from: scored[0].at, to: scored[0].at + quote.length } };
}

export function parseAnnotationFiles(files) {
  const annotations = [], issues = [];
  for (const { path: relative, text } of files) {
    const parsed = parseAnnotationFile(text, relative);
    if (parsed.annotation) annotations.push(parsed.annotation);
    issues.push(...parsed.issues);
  }
  annotations.sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  return { annotations, issues };
}

export async function readAnnotationDir(root) {
  let names;
  try { names = await readdir(path.join(root, ...ANNOTATION_DIR.split('/'))); }
  catch (error) { if (error.code === 'ENOENT') return { annotations: [], issues: [] }; throw error; }
  const files = await Promise.all(names.filter(name => !name.startsWith('.')).map(async name => {
    const relative = `${ANNOTATION_DIR}/${name}`;
    return { path: relative, text: await readFile(path.join(root, ...relative.split('/')), 'utf8') };
  }));
  return parseAnnotationFiles(files);
}

export const annotatesDocument = (annotation, { path: docPath, objectId }) =>
  annotation.target === docPath || (objectId !== null && annotation.target === objectId);
