#!/usr/bin/env node
// Builds the planner's floor materials (ADR-087) and ground materials (ADR-151) from ambientCG PBR sets (CC0):
//   node scripts/catalogue/build-floors.mjs <folder or zip> [<folder or zip> ...]
// Download each set's "1K-JPG" zip from https://ambientcg.com/a/<AssetId>; the script checks every SHA-256. A folder
// is searched for zips, and its subfolders one level down (one folder per download). Sets whose zip isn't given keep
// their committed textures.
// Output (committed):
//   libs/planner/three/src/assets/floors/<id>/{color,normal,roughness}.webp  served at /planner/floors/...
//   libs/planner/three/src/assets/ground/<id>/{color,normal,roughness}.webp  served at /planner/ground/...
//   libs/planner/engine/src/lib/scene/floor-materials.ts                    ids, names and tile sizes
//   libs/planner/engine/src/lib/house/ground-materials.ts                   the same for the ground
// Colour maps stay at 1024 px; normal and roughness maps are halved, which keeps a room's floor under ~400 KB.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// sizeM: the real-world width and height one texture tile covers (ambientCG's published dimensions where given).
const FLOORS = [
  {
    id: 'oak',
    name: 'Light oak',
    asset: 'WoodFloor051',
    sizeM: [1.8, 1.8],
    sha256: '3f493484eab1ec5e1c466b90e515003b286fc6d7f84ff8ff6485900bfc26cef5',
  },
  {
    id: 'walnut',
    name: 'Dark walnut',
    asset: 'WoodFloor041',
    sizeM: [1.9, 1.9],
    sha256: 'e7364ef32a8db269b2475e76a7e1832eca82bdf6574191cd96b1cdb2b362cdc6',
  },
  {
    id: 'pine',
    name: 'Rustic pine',
    asset: 'WoodFloor043',
    sizeM: [1.3, 0.65],
    sha256: '0bd1309b36c9a0add6fd9b4108f8cba73ba475afb6fb824c42bb05080c01403b',
  },
  {
    id: 'stone-tile',
    name: 'Grey stone tile',
    asset: 'Tiles038',
    sizeM: [1.1, 0.55],
    sha256: '2072127386eb349d71af31de1a23626581b8d745a16c1aed047b075f5e6bf3a3',
  },
  {
    id: 'marble',
    name: 'White marble',
    asset: 'Tiles054',
    sizeM: [1.2, 1.2],
    sha256: 'fda4d26036ee6d07b75011049231ff38d78f5c511388ced54b6d1bf39e19163e',
  },
  {
    id: 'black-tile',
    name: 'Black tile',
    asset: 'Tiles108',
    sizeM: [1, 1],
    sha256: '7ca45522c27003d6568c53ebe630833299f2e21d020dab88cb09652e6398355a',
  },
  {
    id: 'carpet-beige',
    name: 'Beige carpet',
    asset: 'Carpet016',
    sizeM: [1.7, 1.7],
    sha256: 'b9e67b5d42cb47cead082dedae3767ae228175c857b6b3af6fe7bd4e69237b81',
  },
  {
    id: 'concrete',
    name: 'Polished concrete',
    asset: 'Concrete034',
    sizeM: [1.1, 0.55],
    sha256: '5839d284d94ffb8d2a56df742ec522b13dd311c52dbd42b8fd33f0409ceedb81',
  },
];
// The ground and garden (PLAN section 21.8). Decking reuses the wood floors and concrete the floor's concrete.
const GROUNDS = [
  {
    id: 'grass',
    name: 'Grass',
    asset: 'Grass004',
    sizeM: [1.4, 1.4],
    sha256: '4b63495f459db8481f4d5144e4e9069345c81cf898cc71f2216f5dd3bb344469',
  },
  {
    id: 'soil',
    name: 'Soil',
    asset: 'Ground048',
    sizeM: [1.4, 1.4],
    sha256: '3decfdd20e6c8f8c1ff02840cbd336922fca678e23987111af4bebb0a7a89c96',
  },
  {
    id: 'sand',
    name: 'Sand',
    asset: 'Ground080',
    sizeM: [2, 2],
    sha256: '2a615944f0fe8ca943da459c362fff57f7065526f931d610b19026e49f0a7589',
  },
  {
    id: 'rock',
    name: 'Rock',
    asset: 'Rock020',
    sizeM: [2, 2],
    sha256: '6f7422bb4a8a364dd222646734e20c71e055d9210dae63df6c325cc200482a99',
  },
  {
    id: 'gravel',
    name: 'Gravel',
    asset: 'Gravel023',
    sizeM: [1.5, 1.5],
    sha256: 'a00e7fd6246db4ae228473aac14f1bc427bd93f228ebe347a5d6390dd838b0a8',
  },
  {
    id: 'paving-sandstone',
    name: 'Sandstone paving',
    asset: 'PavingStones146',
    sizeM: [1.2, 1.2],
    sha256: '5c7f3761f2bb3e721964efd37247f8037aa3bd367aa4d3f13252baf38e1192bc',
  },
  {
    id: 'paving-slate',
    name: 'Slate paving',
    asset: 'PavingStones111',
    sizeM: [2.4, 2.4],
    sha256: '6229c66cde8538a8278f891cc242275e10176a6fee588a290012368984d9d834',
  },
  {
    id: 'paving-brick',
    name: 'Brick paving',
    asset: 'PavingStones092',
    sizeM: [1.55, 1.55],
    sha256: '4e2fb75243e38de8c23cc7740f2ef34ff933f30994590b221631b13167feedf5',
  },
  {
    id: 'pool-tiles',
    name: 'Pool tiles',
    asset: 'Tiles132A',
    sizeM: [1, 1],
    sha256: '6e70e35a0df83de344c717eb6cdc7dcc3f38bbefab6e89449cefaff5f38228d1',
  },
];
const SETS = [
  ...FLOORS.map((f) => ({ ...f, folder: 'floors' })),
  ...GROUNDS.map((g) => ({ ...g, folder: 'ground' })),
];

const MAPS = [
  { file: 'Color', out: 'color', scale: 1 },
  { file: 'NormalGL', out: 'normal', scale: 0.5 },
  { file: 'Roughness', out: 'roughness', scale: 0.5 },
];

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const assetDir = join(repo, 'libs', 'planner', 'three', 'src', 'assets');
const tsFile = join(repo, 'libs', 'planner', 'engine', 'src', 'lib', 'scene', 'floor-materials.ts');
const groundTsFile = join(repo, 'libs', 'planner', 'engine', 'src', 'lib', 'house', 'ground-materials.ts');
const sources = process.argv.slice(2);
if (sources.length === 0) {
  console.error('Usage: node scripts/catalogue/build-floors.mjs <folder or zip> [<folder or zip> ...]');
  process.exit(2);
}

/** Every zip given: the files named, the zips in each folder named and in its subfolders. */
const zips = sources.flatMap((s) => {
  if (!statSync(s).isDirectory()) return [resolve(s)];
  return readdirSync(s).flatMap((f) => {
    const path = join(resolve(s), f);
    if (statSync(path).isDirectory()) {
      return readdirSync(path)
        .filter((g) => g.endsWith('.zip'))
        .map((g) => join(path, g));
    }
    return f.endsWith('.zip') ? [path] : [];
  });
});
const tar =
  process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'tar.exe')
    : 'bsdtar';
const work = mkdtempSync(join(tmpdir(), 'spacecraft-floors-'));
const building = [];
for (const floor of SETS) {
  // Accept the asset id anywhere in the file name (browsers rename duplicate downloads).
  const zip = zips.find((z) => basename(z).includes(`${floor.asset}_`));
  if (!zip) {
    console.log(`${floor.id.padEnd(18)} kept (no ${floor.asset} zip given)`);
    continue;
  }
  const sha = createHash('sha256').update(readFileSync(zip)).digest('hex');
  if (sha !== floor.sha256) throw new Error(`${zip}: unexpected sha256 ${sha}`);
  const dest = join(work, floor.id);
  mkdirSync(dest);
  execFileSync(tar, ['-xf', zip, '-C', dest, ...MAPS.map((m) => `${floor.asset}_1K-JPG_${m.file}.jpg`)]);
  building.push(floor);
}

const require = createRequire(join(repo, 'package.json'));
const { chromium } = require('@playwright/test');
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><body></body></html>');
    return;
  }
  const file = join(work, path);
  if (!file.startsWith(work) || !existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'image/jpeg' });
  res.end(readFileSync(file));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const browser = await chromium.launch();
try {
  const tab = await browser.newPage();
  await tab.goto(`http://127.0.0.1:${server.address().port}/`);
  for (const floor of building) {
    const outDir = join(assetDir, floor.folder);
    mkdirSync(join(outDir, floor.id), { recursive: true });
    for (const map of MAPS) {
      const url = `/${floor.id}/${floor.asset}_1K-JPG_${map.file}.jpg`;
      const webp = await tab.evaluate(
        async ([u, scale]) => {
          const img = new Image();
          img.src = u;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.naturalWidth * scale);
          canvas.height = Math.round(img.naturalHeight * scale);
          const g = canvas.getContext('2d');
          g.imageSmoothingQuality = 'high';
          g.drawImage(img, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL('image/webp', 0.85);
        },
        [url, map.scale],
      );
      if (!webp.startsWith('data:image/webp')) throw new Error('This Chromium cannot encode WebP.');
      writeFileSync(join(outDir, floor.id, `${map.out}.webp`), Buffer.from(webp.split(',')[1], 'base64'));
    }
    console.log(`${floor.id.padEnd(18)} ${floor.asset}`);
  }
} finally {
  await browser.close();
  server.close();
  rmSync(work, { recursive: true, force: true });
}

const entries = FLOORS.map(
  (f) =>
    `  { id: '${f.id}', name: '${f.name}', widthM: ${f.sizeM[0]}, heightM: ${f.sizeM[1]}, source: 'ambientCG ${f.asset}' },`,
).join('\n');
mkdirSync(dirname(tsFile), { recursive: true });
writeFileSync(
  tsFile,
  `// Generated by scripts/catalogue/build-floors.mjs. Do not edit by hand.
// Floor materials (CC0, ambientCG; see ASSETS.md). The server keeps the same id list (SceneLimits.FloorMaterials).

export interface FloorMaterial {
  readonly id: string;
  readonly name: string;
  /** Real-world size of one texture tile, in metres. */
  readonly widthM: number;
  readonly heightM: number;
  readonly source: string;
}

export const FLOOR_MATERIALS: readonly FloorMaterial[] = [
${entries}
];

export const FLOOR_MATERIAL_IDS: readonly string[] = FLOOR_MATERIALS.map((m) => m.id);
`,
);
const groundEntries = GROUNDS.map(
  (g) =>
    `  { id: '${g.id}', name: '${g.name}', widthM: ${g.sizeM[0]}, heightM: ${g.sizeM[1]}, source: 'ambientCG ${g.asset}' },`,
).join('\n');
writeFileSync(
  groundTsFile,
  `// Generated by scripts/catalogue/build-floors.mjs. Do not edit by hand.
// Ground and garden textures (CC0, ambientCG; see ASSETS.md), shipped under the planner's ground/<id>/. Decking uses
// the wood floors and concrete the floor's concrete (scene/floor-materials.ts).

export interface GroundMaterial {
  readonly id: string;
  readonly name: string;
  /** Real-world size of one texture tile, in metres. */
  readonly widthM: number;
  readonly heightM: number;
  readonly source: string;
}

export const GROUND_MATERIALS: readonly GroundMaterial[] = [
${groundEntries}
];
`,
);
// Keep the generated files in the repo's Prettier style so rebuilding gives identical files.
execFileSync(
  process.execPath,
  [join(repo, 'node_modules', 'prettier', 'bin', 'prettier.cjs'), '--write', tsFile, groundTsFile],
  { stdio: 'ignore' },
);
