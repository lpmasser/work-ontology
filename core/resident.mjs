import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// 常驻指令的唯一来源是 InfoHub《InfoHub使用入口》的"常驻指令"一节，安装时写入各 harness 的用户级指令文件。
const LEGACY_SOURCE = 'AI开发工程化/InfoHub使用入口.md';
export const TEAM_SOURCE = 'ontology/InfoHub使用入口.md';
const PERSONAL_SOURCE = 'AI开发工程化/个人常驻指令补充.md';
const RESIDENT_TARGETS = [
  '.codex/AGENTS.md', '.claude/CLAUDE.md', '.config/opencode/AGENTS.md',
  '.gemini/GEMINI.md', '.dsh/AGENTS.md', '.pi/agent/AGENTS.md', '.zcode/AGENTS.md'
];
const RESIDENT_HEADING = '\n## 常驻指令\n';
const RESIDENT_BEGIN = '<!-- infohub:begin';
const RESIDENT_END = '<!-- infohub:end -->';

function residentBody(markdown, root, source) {
  markdown = markdown.replaceAll('\r\n', '\n');
  const start = markdown.indexOf(RESIDENT_HEADING);
  if (start < 0) throw new Error(`${source} 缺少"## 常驻指令"一节`);
  const bodyStart = start + RESIDENT_HEADING.length;
  const end = markdown.indexOf('\n## ', bodyStart);
  const body = markdown.slice(bodyStart, end < 0 ? undefined : end).trim();
  return body.replaceAll('{{INFOHUB_ROOT}}', root).replace(/^### /gm, '# ');
}

function residentBlock(body, source) {
  return `${RESIDENT_BEGIN} 由 work-ontology 从 ${source} 生成，标记之外的内容保留 -->\n\n${body}\n\n${RESIDENT_END}\n`;
}

export function renderResident(markdown, root) {
  return residentBlock(residentBody(markdown, root, LEGACY_SOURCE), LEGACY_SOURCE);
}

// 只替换标记之间的生成段，标记外手写的内容保留；没有标记的旧文件整份都是旧版生成的，直接覆盖。
export function mergeResident(existing, block) {
  const start = existing.indexOf(RESIDENT_BEGIN);
  const end = existing.indexOf(RESIDENT_END, start);
  if (start < 0 || end < 0) return block;
  return existing.slice(0, start) + block.trimEnd() + existing.slice(end + RESIDENT_END.length);
}

// 只写本机已安装的 harness（其配置目录存在），不为没装的 harness 建目录。
export async function writeResident(root, userHome, { teamSource, personalRoot } = {}) {
  let text;
  if (teamSource === undefined) {
    text = renderResident(await readFile(path.join(root, LEGACY_SOURCE), 'utf8'), root);
  } else {
    const bodies = [residentBody(teamSource, root, TEAM_SOURCE)];
    if (personalRoot) {
      bodies.push(residentBody(await readFile(path.join(personalRoot, PERSONAL_SOURCE), 'utf8'), personalRoot, PERSONAL_SOURCE));
    }
    text = residentBlock(bodies.join('\n\n'), TEAM_SOURCE + (personalRoot ? ' 和 ' + PERSONAL_SOURCE : ''));
  }
  for (const rel of RESIDENT_TARGETS) {
    const target = path.join(userHome, rel);
    if (!existsSync(path.dirname(target))) {
      if (teamSource === undefined) console.log(`未安装，跳过常驻指令: ${target}`);
      continue;
    }
    const existing = existsSync(target) ? await readFile(target, 'utf8') : '';
    const updated = teamSource !== undefined && existing && !existing.includes(RESIDENT_BEGIN)
      ? existing.trimEnd() + '\n\n' + text : mergeResident(existing, text);
    if (updated === existing) continue;
    await writeFile(target, updated, 'utf8');
    const report = teamSource === undefined ? console.log : console.error;
    report(`已写入常驻指令: ${target}`);
  }
}

