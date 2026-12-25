// Fails if Three.js, the icon library or the PDF and Word writers leak into the web app's initial bundle (CLAUDE.md §5 performance).
// Initial files = scripts, module preloads and stylesheets referenced by the built index.html.
// Usage: node scripts/check-initial-bundle.mjs [dist/apps/web/browser]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? 'dist/apps/web/browser';
const html = readFileSync(join(root, 'index.html'), 'utf8');
const files = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|mjs))"/g)].map((m) => m[1]);

// Signatures that only appear in a Three.js build, and in @lucide/angular. Lucide is a single module, so one eager
// import pulls every icon used anywhere into the initial bundle (ADR-085).
const lazyThree = 'lazy-load it with the planner';
const forbidden = [
  { re: /\bWebGLRenderer\b/, what: 'Three.js', fix: lazyThree },
  { re: /THREE\.REVISION|REVISION\s*=\s*"\d{3}"/, what: 'Three.js', fix: lazyThree },
  { re: /three\.module/, what: 'Three.js', fix: lazyThree },
  {
    re: /absoluteStrokeWidth/,
    what: '@lucide/angular',
    fix: 'import icons only from lazy routes (apps/web/src/app/icons.ts)',
  },
  { re: /addFileToVFS|jsPDF/, what: 'jsPDF', fix: 'load it with the export' },
  { re: /wordprocessingml/, what: 'docx', fix: 'load it with the export' },
];

let failed = false;
for (const file of files) {
  const source = readFileSync(join(root, file), 'utf8');
  for (const hit of forbidden.filter((f) => f.re.test(source))) {
    console.error(`FAIL ${file} contains ${hit.what} (${hit.re}): ${hit.fix}.`);
    failed = true;
  }
}
console.log(
  `Checked ${files.length} initial file(s): ${failed ? 'forbidden code found' : 'no Three.js, icon library or export writers'}.`,
);
process.exit(failed ? 1 : 0);
