import { existsSync } from 'node:fs';
import path from 'node:path';

export function installedHarnesses(userHome) {
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(userHome, '.config');
  const openCode = process.env.OPENCODE_CONFIG_DIR ?? path.join(xdgConfig, 'opencode');
  return [
    [path.join(userHome, '.claude'), 'CLAUDE.md'],
    [path.join(userHome, '.codex'), 'AGENTS.md'],
    [path.join(userHome, '.pi', 'agent'), 'AGENTS.md'],
    [openCode, 'AGENTS.md'],
    [path.join(userHome, '.gemini'), 'GEMINI.md', path.join('config', 'skills')],
    [path.join(userHome, '.dsh'), 'AGENTS.md'],
    [path.join(userHome, '.zcode'), 'AGENTS.md'],
  ].filter(([directory]) => existsSync(directory));
}
