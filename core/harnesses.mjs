import { existsSync } from 'node:fs';
import path from 'node:path';

export function installedHarnesses(userHome) {
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(userHome, '.config');
  const openCode = process.env.OPENCODE_CONFIG_DIR ?? path.join(xdgConfig, 'opencode');
  const agyHome = path.join(userHome, '.gemini');
  return [
    [path.join(userHome, '.claude'), 'CLAUDE.md'],
    [path.join(userHome, '.codex'), 'AGENTS.md'],
    [path.join(userHome, '.pi', 'agent'), 'AGENTS.md'],
    [openCode, 'AGENTS.md'],
    // agy reads shared Antigravity files and has its own configuration directory.
    [agyHome, 'GEMINI.md', path.join('config', 'skills'), path.join(agyHome, 'antigravity-cli')],
    [path.join(userHome, '.dsh'), 'AGENTS.md'],
    [path.join(userHome, '.zcode'), 'AGENTS.md'],
  ].filter(([directory, , , configDirectory = directory]) => existsSync(configDirectory));
}
