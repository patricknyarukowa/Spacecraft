#!/usr/bin/env node
// Checks the Android app's production origins (docs/RELEASE.md).
//
//   node scripts/check-mobile-release.mjs            consistency only (CI): the production CSP allows the API origin
//                                                    from environment.ts and nothing broader than bare https origins
//   node scripts/check-mobile-release.mjs --release  also refuses placeholders (.invalid) and a missing media origin;
//                                                    the android-release target runs this before building
//
// The production WebView CSP is a meta tag in apps/mobile/src/index.html and the API origin lives in
// apps/mobile/src/environments/environment.ts; this keeps the two in step.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const release = process.argv.includes('--release');
const problems = [];

const environment = readFileSync(join(root, 'apps/mobile/src/environments/environment.ts'), 'utf8');
const html = readFileSync(join(root, 'apps/mobile/src/index.html'), 'utf8');

const setting = (name) => environment.match(new RegExp(`${name}:\\s*'([^']*)'`))?.[1] ?? null;
const apiBaseUrl = setting('apiBaseUrl');
const webAppUrl = setting('webAppUrl');
const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1] ?? null;

if (!apiBaseUrl || !webAppUrl) problems.push('environment.ts must set apiBaseUrl and webAppUrl.');
if (!csp) problems.push('index.html has no Content-Security-Policy meta tag.');

const directives = new Map(
  (csp ?? '')
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .filter((tokens) => tokens[0])
    .map(([name, ...sources]) => [name, sources]),
);

/** Sources other than keywords and the local schemes the WebView needs. */
const remote = (name) =>
  (directives.get(name) ?? []).filter((s) => !s.startsWith("'") && s !== 'data:' && s !== 'blob:');

const isBareHttpsOrigin = (source) => {
  // WHATWG URL parsing accepts "*" in a host name, so wildcards are refused explicitly.
  if (source.includes('*')) return false;
  try {
    const url = new URL(source);
    return url.protocol === 'https:' && !url.username && url.origin === source;
  } catch {
    return false;
  }
};

for (const name of ['default-src', 'script-src', 'style-src', 'worker-src', 'font-src']) {
  if (remote(name).length)
    problems.push(`${name} must not allow remote origins (${remote(name).join(' ')}).`);
}
for (const name of ['img-src', 'connect-src']) {
  for (const source of remote(name)) {
    if (!isBareHttpsOrigin(source)) problems.push(`${name} source "${source}" must be a bare https origin.`);
  }
}

let apiOrigin = null;
try {
  apiOrigin = apiBaseUrl ? new URL(apiBaseUrl).origin : null;
} catch {
  problems.push(`apiBaseUrl "${apiBaseUrl}" is not a URL.`);
}
if (apiOrigin) {
  if (!apiOrigin.startsWith('https://')) problems.push('apiBaseUrl must use https.');
  for (const name of ['img-src', 'connect-src']) {
    if (!remote(name).includes(apiOrigin)) problems.push(`${name} must include the API origin ${apiOrigin}.`);
  }
}

if (release) {
  const placeholders = [apiBaseUrl, webAppUrl, ...remote('img-src'), ...remote('connect-src')].filter((v) =>
    /\.invalid(?=[:/]|$)/.test(v ?? ''),
  );
  if (placeholders.length) {
    problems.push(
      `Replace the placeholder origins before a release build: ${[...new Set(placeholders)].join(', ')}.`,
    );
  }
  const media = remote('img-src').filter((s) => s !== apiOrigin);
  if (!media.length) problems.push('img-src must include the media (Azure Blob) origin.');
  for (const source of media) {
    if (!remote('connect-src').includes(source)) {
      problems.push(`connect-src must include the media origin ${source} as well (models are fetched).`);
    }
  }
}

if (problems.length) {
  console.error(
    `Mobile release configuration${release ? ' (release)' : ''}:\n  - ${problems.join('\n  - ')}`,
  );
  process.exit(1);
}
console.log(`Mobile release configuration OK${release ? ' (release)' : ''}: API ${apiOrigin}.`);
