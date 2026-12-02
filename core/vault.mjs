import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { inspectMarkdown, readAnnotationDir, displayText, locate } from './annotations.mjs';
import { validateModel, buildIndex } from './engine.js';

async function collectMarkdownFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectMarkdownFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(full);
    }
  }
  return files;
}

export const MODEL_PATH = 'ontology/ontology.json';

export async function loadVault(root, { modelText } = {}) {
  const modelPath = path.join(root, MODEL_PATH);
  try {
    modelText ??= await readFile(modelPath, 'utf8');
  } catch (err) {
    throw new Error(`模型文件缺失: ${modelPath} (${err.message})`);
  }

  let model;
  try {
    model = JSON.parse(modelText);
  } catch (err) {
    throw new Error(`模型文件 JSON 无效: ${modelPath} (${err.message})`);
  }

  try {
    validateModel(model);
  } catch (err) {
    throw new Error(`模型定义校验失败: ${modelPath} (${err.message})`);
  }

  const allFiles = [];
  for (const folder of model.folders) {
    let dir = root;
    for (const part of folder.split('/')) {
      if (!part || part.startsWith('.') || part.includes('\\')) {
        throw new Error(`模型目录必须是库内相对路径: ${folder}`);
      }
      dir = path.join(dir, part);
      const entry = await lstat(dir).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!entry?.isDirectory()) { dir = null; break; }
    }
    if (dir) allFiles.push(...await collectMarkdownFiles(dir));
  }

  const notes = [], texts = new Map(), documentIssues = [];

  for (const filePath of allFiles) {
    const relPath = path.relative(root, filePath).split(path.sep).join('/');
    const text = await readFile(filePath, 'utf8');
    const parsed = inspectMarkdown(text, relPath);
    texts.set(relPath, text); documentIssues.push(...parsed.issues);
    if (parsed.frontmatter !== null) notes.push({ path: relPath, frontmatter: parsed.frontmatter, body: parsed.body });
  }

  const index = buildIndex(notes, model);
  index.issues.push(...documentIssues);
  const stored = await readAnnotationDir(root);
  index.issues.push(...stored.issues);
  index.annotations = await Promise.all(stored.annotations.map(async annotation => {
    const object = index.objects.get(annotation.target);
    const docPath = object ? object.path : annotation.target;
    let text = texts.get(docPath);
    if (text === undefined) {
      text = await readFile(path.join(root, ...docPath.split('/')), 'utf8').catch(error => {
        if (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR') return null;
        throw error;
      });
    }
    // A vanished target is reported to the owner, never rejected: renames must not be blocked.
    if (text === null) return { ...annotation, docPath: null, objectId: null, state: 'no-target', anchor: null };
    return { ...annotation, docPath, objectId: object?.id ?? null, ...locate(displayText(text), annotation) };
  }));

  return { model, index, notes };
}
