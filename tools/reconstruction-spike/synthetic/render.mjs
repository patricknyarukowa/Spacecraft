// Spike only: render synthetic rooms with known geometry and camera poses for the reconstruction spike.
// node tools/reconstruction-spike/synthetic/render.mjs OUT_DIR
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const server = http.createServer((req, res) => {
  const f = path.join(here, decodeURIComponent(req.url.split('?')[0].split('#')[0]));
  if (!f.startsWith(here) || !fs.existsSync(f)) {
    res.writeHead(404).end();
    return;
  }
  res
    .writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' })
    .end(fs.readFileSync(f));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;
const size = [600, 800];
const f16 = 739 * (800 / 1600); // 16 mm equivalent, portrait 3:4
const f26 = (26 * 1000) / 43.27;
const vfov = (f) => (2 * Math.atan(400 / f) * 180) / Math.PI;
const rooms = [
  {
    name: 'syn-bedroom',
    W: 4.0,
    L: 5.0,
    H: 2.7,
    furniture: [
      { x: 1.0, z: 3.9, w: 1.6, d: 2.0, h: 0.6, c: 0x2b3a5c },
      { x: 3.65, z: 1.6, w: 0.65, d: 0.6, h: 1.8, c: 0xf5f5f5 },
      { x: 3.7, z: 3.4, w: 0.55, d: 1.2, h: 2.0, c: 0xa8743f },
      { x: 2.2, z: 2.0, w: 1.8, d: 0.85, h: 0.8, c: 0xb59a6a },
    ],
    poses: [
      [0.5, 0.5, 225, 6],
      [3.5, 0.5, 135, 4],
      [3.5, 4.5, 45, 8],
      [0.4, 4.6, -45, 3],
      [2.0, 0.4, 180, 10],
      [2.0, 4.6, 0, 6],
    ],
  },
  {
    name: 'syn-bathroom',
    W: 3.2,
    L: 2.0,
    H: 2.4,
    furniture: [
      { x: 0.35, z: 1.7, w: 0.45, d: 0.6, h: 0.75, c: 0xffffff },
      { x: 2.7, z: 1.5, w: 0.9, d: 0.9, h: 2.0, c: 0xdfe7e8 },
      { x: 1.4, z: 1.75, w: 0.6, d: 0.45, h: 0.85, c: 0xfafafa },
    ],
    poses: [
      [0.3, 0.3, 225, 8],
      [2.9, 0.3, 135, 6],
      [1.6, 0.25, 180, 12],
      [0.3, 1.0, 270, 6],
    ],
  },
];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
page.on('console', (m) => console.log('page:', m.text()));
page.on('pageerror', (e) => console.log('pageerror:', e.message));
page.on('requestfailed', (r) => console.log('reqfail:', r.url()));
page.on('response', (r) => {
  if (r.status() >= 400) console.log('http', r.status(), r.url());
});
for (const r of rooms) {
  const truth = { ...r, size, shots: [] };
  for (const [lens, f] of [
    ['uw', f16],
    ['main', f26],
  ]) {
    for (let i = 0; i < r.poses.length; i++) {
      const [x, z, yaw, pitch] = r.poses[i];
      const cam = { x, z, y: 1.45 + 0.1 * Math.sin(i), yaw, pitch, roll: 0.8 * Math.cos(i), vfov: vfov(f) };
      const q = encodeURIComponent(
        JSON.stringify({ W: r.W, L: r.L, H: r.H, cam, furniture: r.furniture, size }),
      );
      await page.goto(`http://127.0.0.1:${port}/room.html?n=${r.name}-${lens}-${i}#${q}`);
      await page.waitForFunction(() => window.done === true);
      const file = `${r.name}-${lens}-${i + 1}.png`;
      await page.locator('canvas').screenshot({ path: path.join(out, file) });
      truth.shots.push({ file, lens, focalPx: f, cam });
    }
  }
  fs.writeFileSync(path.join(out, `${r.name}.truth.json`), JSON.stringify(truth, null, 1));
}
await browser.close();
server.close();
console.log('rendered', rooms.map((r) => r.name).join(', '));
