// Type-checks every project's spec files. Vitest strips types without checking them, so a test can pass while its
// fixtures no longer match the API types (Phase 4 found one). CI runs this; locally: node scripts/check-spec-types.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const configs = [];
const walk = (dir, depth) => {
  if (depth > 3) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (existsSync(join(path, 'tsconfig.spec.json'))) configs.push(join(path, 'tsconfig.spec.json'));
    walk(path, depth + 1);
  }
};
walk(join(root, 'apps'), 0);
walk(join(root, 'libs'), 0);

const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
let failed = 0;
for (const config of configs) {
  const result = spawnSync(process.execPath, [tsc, '-p', config, '--noEmit'], {
    cwd: root,
    encoding: 'utf8',
  });
  const name = relative(root, config).replaceAll('\\', '/');
  if (result.status === 0) {
    console.log(`ok   ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}\n${result.stdout}${result.stderr}`);
  }
}

if (configs.length === 0) {
  console.error('No tsconfig.spec.json files found.');
  process.exit(1);
}
process.exit(failed ? 1 : 0);
