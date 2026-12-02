import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const BASE_SOURCE = 'docs/InfoHub使用与接入.md';
const PERSONAL_SOURCE = 'AI开发工程化/个人做事与协作原则.md';
const RESIDENT_TARGETS = [
  '.codex/AGENTS.md', '.claude/CLAUDE.md', '.config/opencode/AGENTS.md',
  '.gemini/GEMINI.md', '.dsh/AGENTS.md', '.pi/agent/AGENTS.md', '.zcode/AGENTS.md'
];
const RESIDENT_HEADING = '\n## 常驻指令\n';
const RESIDENT_BEGIN = '<!-- infohub:begin';
const RESIDENT_END = '<!-- infohub:end -->';

function residentBody(markdown, source) {
  markdown = markdown.replaceAll('\r\n', '\n');
  const start = markdown.indexOf(RESIDENT_HEADING);
  if (start < 0) throw new Error(`${source} 缺少"## 常驻指令"一节`);
  const bodyStart = start + RESIDENT_HEADING.length;
  const end = markdown.indexOf('\n## ', bodyStart);
  const body = markdown.slice(bodyStart, end < 0 ? undefined : end).trim();
  return body.replace(/^### /gm, '# ');
}

function residentBlock(body, source) {
  return `${RESIDENT_BEGIN} 由 work-ontology 从 ${source} 生成，标记之外的内容保留 -->\n\n${body}\n\n${RESIDENT_END}\n`;
}

export function renderResident(markdown, personalMarkdown, personalRoot) {
  const body = residentBody(markdown, BASE_SOURCE);
  if (personalMarkdown === undefined) return residentBlock(body, BASE_SOURCE);
  const personal = residentBody(personalMarkdown, PERSONAL_SOURCE).replaceAll('{{INFOHUB_ROOT}}', personalRoot);
  return residentBlock(body + '\n\n' + personal, BASE_SOURCE + ' 和 ' + PERSONAL_SOURCE);
}

// 只替换生成段，保留手写指令。
export function mergeResident(existing, block) {
  const start = existing.indexOf(RESIDENT_BEGIN);
  const end = existing.indexOf(RESIDENT_END, start);
  if (start < 0 || end < 0) return existing ? existing.trimEnd() + '\n\n' + block : block;
  return existing.slice(0, start) + block.trimEnd() + existing.slice(end + RESIDENT_END.length);
}

// 只写本机已安装的 harness（其配置目录存在），不为没装的 harness 建目录。
export async function writeResident(toolRoot, userHome, personalRoot) {
  const base = await readFile(path.join(toolRoot, BASE_SOURCE), 'utf8');
  const personal = personalRoot && await readFile(path.join(personalRoot, PERSONAL_SOURCE), 'utf8');
  const text = renderResident(base, personal, personalRoot);
  for (const rel of RESIDENT_TARGETS) {
    const target = path.join(userHome, rel);
    if (!existsSync(path.dirname(target))) continue;
    const existing = existsSync(target) ? await readFile(target, 'utf8') : '';
    const updated = mergeResident(existing, text);
    if (updated === existing) continue;
    await writeFile(target, updated, 'utf8');
    console.error(`已写入常驻指令: ${target}`);
  }
}
