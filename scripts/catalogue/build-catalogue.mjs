#!/usr/bin/env node
// Builds the seeded catalogue (ADR-087, ADR-151) from Kenney's kits (CC0):
//   node scripts/catalogue/build-catalogue.mjs <kit.zip> [<kit.zip>]
// The kits are the Furniture Kit (https://kenney.nl/assets/furniture-kit, items.mjs) and the Nature Kit
// (https://kenney.nl/assets/nature-kit, outdoor.mjs, category Outdoor). Each zip is recognised by its SHA-256 and
// anything else is refused. Only the lists of the kits given are rebuilt: the other list's models, thumbnails and
// manifest entries are kept as committed.
// Output (committed): assets/catalogue/models/*.glb, assets/catalogue/thumbnails/*.webp, assets/catalogue/manifest.json.
// Items with a `shape` are drawn by shapes.mjs instead of taken from a kit (the "Box", ADR-119; outdoor shapes).
//
// For each model in items.mjs it
//   1. turns Kenney's unlit materials into matte PBR ones (so they take light and shadow), renames upholstery
//      materials to `fabric` / `fabricDark` (the planner tints those with the chosen variant) and tones the colours
//      down to the product's calm palette;
//   2. measures the model with Three.js and scales its real-world size uniformly from one reference dimension
//      (or takes an explicit size where the model's proportions are unrealistic);
//   3. renders a 512 px WebP thumbnail in headless Chromium (the server re-encodes it like any upload).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ITEMS, VARIANT_COLOURS, itemId } from './items.mjs';
import { OUTDOOR_ITEMS } from './outdoor.mjs';
import { SHAPES } from './shapes.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(repo, 'assets', 'catalogue');

const zips = process.argv.slice(2);
if (zips.length === 0) {
  console.error(
    'Usage: node scripts/catalogue/build-catalogue.mjs <kenney_furniture-kit.zip> [<kenney_nature-kit.zip>]',
  );
  process.exit(2);
}

// ---- 1. Extract and convert materials ----
const work = mkdtempSync(join(tmpdir(), 'spacecraft-catalogue-'));
// Windows 10+ (System32\tar.exe) and macOS ship bsdtar, which reads zip archives. Name it explicitly on Windows:
// Git Bash's GNU tar comes first on PATH there and treats "C:" as a remote host.
const tar =
  process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'tar.exe')
    : 'bsdtar';
mkdirSync(join(out, 'models'), { recursive: true });
mkdirSync(join(out, 'thumbnails'), { recursive: true });

/** sRGB hex to glTF's linear colour factor. */
const linear = (hex) =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return +(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).toFixed(4);
  });

// Kenney's material names, mapped to a planner name, colour (null keeps the original) and roughness.
const MATERIALS = {
  carpet: { name: 'fabric', colour: '#CDBFA8', roughness: 0.95 },
  carpetBlue: { name: 'fabric', colour: '#CDBFA8', roughness: 0.95 },
  carpetDarker: { name: 'fabricDark', colour: '#9C8F7B', roughness: 0.95 },
  carpetWhite: { name: 'linen', colour: '#F3F1EC', roughness: 0.9 },
  wood: { name: 'wood', colour: '#C9A27C', roughness: 0.7 },
  woodDark: { name: 'woodDark', colour: '#94704F', roughness: 0.7 },
  metal: { name: 'metal', colour: null, roughness: 0.4 },
  metalLight: { name: 'metalLight', colour: null, roughness: 0.35 },
  metalMedium: { name: 'metalMedium', colour: null, roughness: 0.4 },
  metalDark: { name: 'metalDark', colour: null, roughness: 0.45 },
  glass: { name: 'glass', colour: null, roughness: 0.1 },
  lamp: { name: 'lamp', colour: null, roughness: 0.6 },
  plant: { name: 'plant', colour: '#7FA37A', roughness: 0.8 },
  _defaultMat: { name: 'default', colour: null, roughness: 0.8 },
};

// The Nature Kit's bright greens and teals, toned down to the same calm palette.
const NATURE_MATERIALS = {
  grass: { name: 'grass', colour: '#8DAA73', roughness: 0.9 },
  leafsGreen: { name: 'leaves', colour: '#7FA37A', roughness: 0.85 },
  leafsDark: { name: 'leavesDark', colour: '#5E7F5A', roughness: 0.85 },
  leafsFall: { name: 'leavesFall', colour: '#C98B4F', roughness: 0.85 },
  dirt: { name: 'soil', colour: '#8C6B4F', roughness: 0.95 },
  dirtDark: { name: 'soilDark', colour: '#6E5240', roughness: 0.95 },
  stone: { name: 'stone', colour: '#B9B2A7', roughness: 0.9 },
  stoneDark: { name: 'stoneDark', colour: '#8E877D', roughness: 0.9 },
  wood: { name: 'wood', colour: '#C9A27C', roughness: 0.7 },
  woodDark: { name: 'woodDark', colour: '#94704F', roughness: 0.7 },
  woodBark: { name: 'bark', colour: '#8A6A4E', roughness: 0.9 },
  woodBarkDark: { name: 'barkDark', colour: '#6F543E', roughness: 0.9 },
  woodBirch: { name: 'birch', colour: '#E8E0D2', roughness: 0.8 },
  woodInner: { name: 'woodInner', colour: '#D9BE9A', roughness: 0.8 },
  water: { name: 'water', colour: '#8FB8C2', roughness: 0.1 },
  colorRed: { name: 'petalRed', colour: '#C4584E', roughness: 0.7 },
  colorRedDark: { name: 'petalRedDark', colour: '#9E4440', roughness: 0.7 },
  colorPurple: { name: 'petalPurple', colour: '#9C8BC4', roughness: 0.7 },
  colorWhite: { name: 'petalWhite', colour: '#F1EEE8', roughness: 0.7 },
  colorYellow: { name: 'petalYellow', colour: '#E2C36B', roughness: 0.7 },
  colorTan: { name: 'petalTan', colour: '#D9A97A', roughness: 0.7 },
  corn: { name: 'corn', colour: '#E2C36B', roughness: 0.7 },
  _defaultMat: { name: 'default', colour: null, roughness: 0.8 },
};

/** The kits, by the SHA-256 of their zip; each builds its own item list. */
const KITS = [
  {
    id: 'furniture',
    name: 'Kenney Furniture Kit 2.0',
    url: 'https://kenney.nl/assets/furniture-kit',
    sha256: 'e67652d0932cee41683f74711c03d3e192a2af9979ef8e6b237711f5482d46b0',
    materials: MATERIALS,
    items: ITEMS,
  },
  {
    id: 'nature',
    name: 'Kenney Nature Kit 2.1',
    url: 'https://kenney.nl/assets/nature-kit',
    sha256: 'fa7974a0d342bfe63c38664ba9f8ec1a4aab8ea25f099bdc56870e33588c4d9d',
    materials: NATURE_MATERIALS,
    items: OUTDOOR_ITEMS.map((i) => ({ ...i, category: 'Outdoor' })),
  },
];

const given = new Map();
for (const zip of zips) {
  const sha = createHash('sha256').update(readFileSync(zip)).digest('hex');
  const kit = KITS.find((k) => k.sha256 === sha);
  if (!kit) {
    console.error(
      `Unexpected archive ${zip} (sha256 ${sha}). Expected one of: ${KITS.map((k) => `${k.name} ${k.sha256}`).join('; ')}.`,
    );
    process.exit(1);
  }
  const dir = join(work, kit.id);
  mkdirSync(dir);
  execFileSync(tar, ['-xf', resolve(zip), '-C', dir, 'Models/GLTF format']);
  given.set(kit.id, dir);
}
const building = KITS.filter((k) => given.has(k.id));

function convert(glb, materials) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  const bin = glb.subarray(20 + jsonLength);
  for (const m of json.materials ?? []) {
    const rule = materials[m.name] ?? { name: m.name, colour: null, roughness: 0.8 };
    m.name = rule.name;
    delete m.extensions;
    const pbr = (m.pbrMetallicRoughness ??= {});
    if (rule.colour) pbr.baseColorFactor = [...linear(rule.colour), pbr.baseColorFactor?.[3] ?? 1];
    pbr.metallicFactor = 0;
    pbr.roughnessFactor = rule.roughness;
  }
  json.extensionsUsed = (json.extensionsUsed ?? []).filter((e) => e !== 'KHR_materials_unlit');
  json.extensionsRequired = (json.extensionsRequired ?? []).filter((e) => e !== 'KHR_materials_unlit');
  if (json.extensionsUsed.length === 0) delete json.extensionsUsed;
  if (json.extensionsRequired.length === 0) delete json.extensionsRequired;
  json.asset = {
    ...json.asset,
    copyright: 'Kenney (www.kenney.nl), CC0 1.0. Materials adjusted for Spacecraft.',
  };

  let text = Buffer.from(JSON.stringify(json), 'utf8');
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(text.length, 0);
  chunk.writeUInt32LE(0x4e4f534a, 4);
  const total = 12 + 8 + text.length + bin.length;
  header.writeUInt32LE(total, 8);
  return Buffer.concat([header, chunk, text, bin]);
}

for (const kit of building) {
  for (const item of kit.items) {
    if (item.shape) {
      writeFileSync(join(out, 'models', `${item.key}.glb`), SHAPES[item.shape]());
      continue;
    }
    const source = readFileSync(join(given.get(kit.id), 'Models', 'GLTF format', `${item.key}.glb`));
    writeFileSync(join(out, 'models', `${item.key}.glb`), convert(source, kit.materials));
  }
}
rmSync(work, { recursive: true, force: true });

// ---- 2 and 3. Measure and render in a real browser ----
const require = createRequire(join(repo, 'package.json'));
const { chromium } = require('@playwright/test');
const page = `<!doctype html><html><body style="margin:0"><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
const size = 512;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(size, size);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);
const loader = new GLTFLoader();
window.measure = async (url) => {
  const root = (await loader.loadAsync(url)).scene;
  const s = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  return [s.x, s.y, s.z];
};
window.render = async (url, dims) => {
  const root = (await loader.loadAsync(url)).scene;
  // The planner's normalisation: footprint centred on the origin, base on the floor, scaled to the catalogue size.
  const box = new THREE.Box3().setFromObject(root);
  const s = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  const k = new THREE.Vector3(dims.w / 1000 / s.x, dims.h / 1000 / s.y, dims.d / 1000 / s.z);
  root.position.set(-c.x * k.x, -box.min.y * k.y, -c.z * k.z);
  root.scale.copy(k);
  const holder = new THREE.Group(); holder.add(root);
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#F3F0EB');
  scene.add(holder);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b0a4, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  const span = Math.max(dims.w, dims.d, dims.h) / 1000;
  sun.position.set(span * 1.5, span * 3, span * 2);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 0.01, far: span * 8 });
  sun.shadow.radius = 4;
  scene.add(sun);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(span * 6, span * 6), new THREE.ShadowMaterial({ opacity: 0.18 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  // Front three-quarter view, framed to the bounding sphere.
  const fitted = new THREE.Box3().setFromObject(holder);
  const sphere = fitted.getBoundingSphere(new THREE.Sphere());
  const camera = new THREE.PerspectiveCamera(28, 1, 0.01, 100);
  const dist = sphere.radius / Math.sin(THREE.MathUtils.degToRad(28 / 2)) * 1.05;
  const dir = new THREE.Vector3(0.55, 0.5, 1).normalize();
  camera.position.copy(sphere.center).addScaledVector(dir, dist);
  camera.lookAt(sphere.center);
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/webp', 0.9);
};
window.ready = true;
</script></body></html>`;

const types = { '.js': 'text/javascript', '.glb': 'model/gltf-binary' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (path === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page);
    return;
  }
  const file = path.startsWith('/three/')
    ? join(repo, 'node_modules', path)
    : join(out, 'models', path.slice('/models/'.length));
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const tab = await browser.newPage();
  tab.on('pageerror', (e) => console.error(e.message));
  await tab.goto(`http://127.0.0.1:${server.address().port}/`);
  await tab.waitForFunction(() => window.ready === true);

  const committed = existsSync(join(out, 'manifest.json'))
    ? JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')).items
    : [];
  const manifest = [];
  for (const kit of KITS) {
    if (!given.has(kit.id)) {
      // Not rebuilt: keep the committed entries of this kit's list.
      const ids = new Set(kit.items.map((i) => itemId(i.n)));
      manifest.push(...committed.filter((e) => ids.has(e.id)));
      continue;
    }
    for (const item of kit.items) {
      const url = `/models/${item.key}.glb`;
      let dims;
      if (item.size) {
        dims = { w: item.size[0], d: item.size[1], h: item.size[2] };
      } else {
        const [x, y, z] = await tab.evaluate((u) => window.measure(u), url);
        const axis = { w: x, d: z, h: y }[item.ref[0]];
        const k = item.ref[1] / 1000 / axis;
        const mm = (v) => Math.max(10, Math.round((v * k * 1000) / 10) * 10);
        dims = { w: mm(x), d: mm(z), h: mm(y) };
      }
      const png = await tab.evaluate(([u, d]) => window.render(u, d), [url, dims]);
      writeFileSync(join(out, 'thumbnails', `${item.key}.webp`), Buffer.from(png.split(',')[1], 'base64'));
      manifest.push({
        id: itemId(item.n),
        key: item.key,
        name: item.name,
        category: item.category,
        widthMm: dims.w,
        depthMm: dims.d,
        heightMm: dims.h,
        elevationMm: item.elevationMm ?? 0,
        minScale: item.scale[0],
        maxScale: item.scale[1],
        variants: (item.variants ?? []).map((name) => ({ name, colourHex: VARIANT_COLOURS[name] })),
        licence: item.shape ? 'Original' : 'CC0-1.0',
        attribution: item.shape ? null : 'Kenney (www.kenney.nl)',
        sourceUrl: item.shape ? null : kit.url,
        model: `models/${item.key}.glb`,
        thumbnail: `thumbnails/${item.key}.webp`,
      });
      console.log(`${item.key.padEnd(28)} ${dims.w} x ${dims.d} x ${dims.h} mm`);
    }
  }
  writeFileSync(
    join(out, 'manifest.json'),
    JSON.stringify(
      {
        $comment: 'Generated by scripts/catalogue/build-catalogue.mjs. Do not edit by hand.',
        sources: KITS.map((k) => ({ name: k.name, url: k.url, sha256: k.sha256 })),
        items: manifest,
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  await browser.close();
  server.close();
}
