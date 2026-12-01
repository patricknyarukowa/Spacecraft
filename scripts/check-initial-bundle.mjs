// Fails if Three.js (or the planner engine) leaks into the web app's initial bundle (CLAUDE.md §5 performance).
// Initial files = scripts, module preloads and stylesheets referenced by the built index.html.
// Usage: node scripts/check-initial-bundle.mjs [dist/apps/web/browser]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? 'dist/apps/web/browser';
const html = readFileSync(join(root, 'index.html'), 'utf8');
const files = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|mjs))"/g)].map((m) => m[1]);

// Signatures that only appear in a Three.js build.
const forbidden = [/\bWebGLRenderer\b/, /THREE\.REVISION|REVISION\s*=\s*"\d{3}"/, /three\.module/];

let failed = false;
for (const file of files) {
  const source = readFileSync(join(root, file), 'utf8');
  const hit = forbidden.find((re) => re.test(source));
  if (hit) {
    console.error(`FAIL ${file} contains ${hit}: Three.js must be lazy-loaded with the planner.`);
    failed = true;
  }
}
console.log(`Checked ${files.length} initial file(s): ${failed ? 'Three.js found' : 'no Three.js'}.`);
process.exit(failed ? 1 : 0);
