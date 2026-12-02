import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { validateCommit } from './validate.mjs';

for (const line of readFileSync(0, 'utf8').trim().split('\n')) {
  const [, commit, ref, base] = line.split(/\s+/);
  if (ref === 'refs/heads/main' && !/^0+$/.test(commit)) {
    await validateCommit(process.cwd(), base, commit, tmpdir());
  }
}
