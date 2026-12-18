// Simple catalogue models drawn by our own script (ADR-118, ADR-119): boxes and cylinders in the same matte, low-poly
// style as the Kenney models, written as GLB without any dependency. Original work for this project.
//
// Parts are in millimetres with y up; the model's front faces +z (the planner turns +z to the plan's south), its back
// is at z = 0 and its footprint starts at x = 0. Each model's overall size matches its catalogue size in items.mjs, so
// the planner's per-axis scaling keeps the proportions drawn here.

/** sRGB hex to glTF's linear colour factor. */
export const linear = (hex) =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return +(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).toFixed(4);
  });

/** The shared palette, close to the converted Kenney materials. Names starting `fabric` take the variant colour. */
const PALETTE = {
  wood: { colour: '#C9A27C', roughness: 0.7 },
  woodDark: { colour: '#94704F', roughness: 0.7 },
  white: { colour: '#EDEBE7', roughness: 0.6 },
  metal: { colour: '#A9AEB1', roughness: 0.4 },
  metalDark: { colour: '#5F6467', roughness: 0.45 },
  black: { colour: '#3A3A3C', roughness: 0.5 },
  fabric: { colour: '#CDBFA8', roughness: 0.95 },
  linen: { colour: '#F3F1EC', roughness: 0.9 },
  glass: { colour: '#CFE0E3', roughness: 0.1 },
  plant: { colour: '#7FA37A', roughness: 0.8 },
  pot: { colour: '#B9876A', roughness: 0.8 },
  art: { colour: '#8FA6B3', roughness: 0.8 },
  artWarm: { colour: '#D9A38F', roughness: 0.8 },
  board: { colour: '#F7F7F5', roughness: 0.5 },
  wicker: { colour: '#C8AE86', roughness: 0.9 },
  box: { colour: '#D9CDB8', roughness: 0.9 },
  boxLid: { colour: '#C4B59C', roughness: 0.9 },
  plaster: { colour: '#E8E4DC', roughness: 0.85 },
  stone: { colour: '#B9B2A7', roughness: 0.9 },
  stoneDark: { colour: '#8E877D', roughness: 0.9 },
  soot: { colour: '#2E2B29', roughness: 0.95 },
  ember: { colour: '#D98A4E', roughness: 0.3 },
  // Outdoor (PLAN section 21.8)
  canvas: { colour: '#E9E2D3', roughness: 0.9 },
  water: { colour: '#8FB8C2', roughness: 0.1 },
  sand: { colour: '#D9C9A3', roughness: 0.95 },
  soil: { colour: '#6E5642', roughness: 0.95 },
  playRed: { colour: '#C46F4E', roughness: 0.6 },
  playBlue: { colour: '#6F8FA6', roughness: 0.6 },
  playYellow: { colour: '#E2C36B', roughness: 0.6 },
  bin: { colour: '#4E5D4B', roughness: 0.7 },
  carBody: { colour: '#8E9AA3', roughness: 0.4 },
  lamp: { colour: '#F6E7B9', roughness: 0.3 },
  roofTile: { colour: '#8A5A44', roughness: 0.8 },
};

// ---- Geometry ----

/** A box part from (x0, y0, z0) to (x1, y1, z1). */
const b = (x0, y0, z0, x1, y1, z1, m) => ({ kind: 'box', min: [x0, y0, z0], max: [x1, y1, z1], m });

/**
 * A cylinder part: base centre (x, y, z), `len` along +`axis`, radius `r` at the base and `r2` at the end (a cone or
 * a tapered pot when different), `seg` flat sides, the first side starting `start` radians round from +x.
 */
const c = (x, y, z, r, len, m, { axis = 'y', r2 = r, seg = 16, start = 0, top = true } = {}) => ({
  kind: 'cylinder',
  at: [x, y, z],
  r,
  r2,
  len,
  axis,
  seg,
  start,
  top,
  m,
});

/** The part turned `deg` degrees about the x or z axis through `pivot` ([x, y, z] mm): a chute, a roof slope, a leg. */
const turned = (part, axis, deg, pivot) => ({ ...part, rot: { axis, deg, pivot } });

function rotate(g, { axis, deg, pivot }) {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // About x: (y, z) -> (y cos - z sin, y sin + z cos); about z: (x, y) -> (x cos - y sin, x sin + y cos).
  const [i, j] = axis === 'x' ? [1, 2] : [0, 1];
  for (let k = 0; k < g.positions.length; k += 3) {
    const u = g.positions[k + i] - pivot[i];
    const v = g.positions[k + j] - pivot[j];
    g.positions[k + i] = pivot[i] + u * cos - v * sin;
    g.positions[k + j] = pivot[j] + u * sin + v * cos;
    const nu = g.normals[k + i];
    const nv = g.normals[k + j];
    g.normals[k + i] = nu * cos - nv * sin;
    g.normals[k + j] = nu * sin + nv * cos;
  }
  return g;
}

function boxGeometry([x0, y0, z0], [x1, y1, z1]) {
  const faces = [
    [
      [1, 0, 0],
      [
        [x1, y0, z1],
        [x1, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
      ],
    ],
    [
      [-1, 0, 0],
      [
        [x0, y0, z0],
        [x0, y0, z1],
        [x0, y1, z1],
        [x0, y1, z0],
      ],
    ],
    [
      [0, 1, 0],
      [
        [x0, y1, z1],
        [x1, y1, z1],
        [x1, y1, z0],
        [x0, y1, z0],
      ],
    ],
    [
      [0, -1, 0],
      [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y0, z1],
        [x0, y0, z1],
      ],
    ],
    [
      [0, 0, 1],
      [
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
      ],
    ],
    [
      [0, 0, -1],
      [
        [x1, y0, z0],
        [x0, y0, z0],
        [x0, y1, z0],
        [x1, y1, z0],
      ],
    ],
  ];
  const g = { positions: [], normals: [], indices: [] };
  for (const [normal, corners] of faces) {
    const base = g.positions.length / 3;
    for (const corner of corners) {
      g.positions.push(...corner);
      g.normals.push(...normal);
    }
    g.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return g;
}

/** Built upright around the origin, then turned so +y becomes the part's axis and moved to its base centre. */
function cylinderGeometry({ at, r, r2, len, axis, seg, start = 0, top = true }) {
  const g = { positions: [], normals: [], indices: [] };
  const ring = (i) => [Math.cos((i / seg) * Math.PI * 2 + start), Math.sin((i / seg) * Math.PI * 2 + start)];
  const slope = r - r2;
  for (let i = 0; i < seg; i++) {
    const [c0, s0] = ring(i);
    const [c1, s1] = ring(i + 1);
    const [cm, sm] = ring(i + 0.5);
    const base = g.positions.length / 3;
    g.positions.push(r * c0, 0, r * s0, r * c1, 0, r * s1, r2 * c1, len, r2 * s1, r2 * c0, len, r2 * s0);
    const n = Math.hypot(len, slope);
    for (let k = 0; k < 4; k++) g.normals.push((cm * len) / n, slope / n, (sm * len) / n);
    g.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  for (const [y, radius, ny] of [
    [len, r2, 1],
    [0, r, -1],
  ]) {
    if (radius <= 0 || (ny > 0 && !top)) continue;
    const centre = g.positions.length / 3;
    g.positions.push(0, y, 0);
    g.normals.push(0, ny, 0);
    for (let i = 0; i < seg; i++) {
      const [cs, sn] = ring(i);
      g.positions.push(radius * cs, y, radius * sn);
      g.normals.push(0, ny, 0);
    }
    for (let i = 0; i < seg; i++) {
      const a = centre + 1 + i;
      const bb = centre + 1 + ((i + 1) % seg);
      g.indices.push(...(ny > 0 ? [centre, bb, a] : [centre, a, bb]));
    }
  }
  // Rotations that keep the winding: y to x is (x, y, z) -> (y, -x, z); y to z is (x, y, z) -> (x, -z, y).
  const turn = axis === 'x' ? ([x, y, z]) => [y, -x, z] : axis === 'z' ? ([x, y, z]) => [x, -z, y] : (v) => v;
  for (let i = 0; i < g.positions.length; i += 3) {
    const p = turn(g.positions.slice(i, i + 3));
    const n = turn(g.normals.slice(i, i + 3));
    for (let k = 0; k < 3; k++) {
      g.positions[i + k] = p[k] + at[k];
      g.normals[i + k] = n[k];
    }
  }
  return g;
}

/** A GLB with one primitive per material; parts in millimetres, written in metres. */
export function glb(parts, copyright = 'Spacecraft, generated shape. Original work.') {
  const byMaterial = new Map();
  for (const part of parts) {
    if (!PALETTE[part.m]) throw new Error(`Unknown material ${part.m}`);
    const shape = part.kind === 'box' ? boxGeometry(part.min, part.max) : cylinderGeometry(part);
    const g = part.rot ? rotate(shape, part.rot) : shape;
    const merged = byMaterial.get(part.m) ?? { positions: [], normals: [], indices: [] };
    const base = merged.positions.length / 3;
    merged.positions.push(...g.positions.map((v) => v / 1000));
    merged.normals.push(...g.normals);
    merged.indices.push(...g.indices.map((i) => i + base));
    byMaterial.set(part.m, merged);
  }
  const names = [...byMaterial.keys()];
  const chunks = [];
  let offset = 0;
  const bufferViews = [];
  const accessors = [];
  const add = (typed, target) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    chunks.push(padded);
    offset += padded.length;
    return bufferViews.length - 1;
  };
  const primitives = names.map((name, material) => {
    const g = byMaterial.get(name);
    if (g.positions.length / 3 > 65535) throw new Error('Too many vertices for 16-bit indices');
    const axis = (a) => g.positions.filter((_, i) => i % 3 === a);
    const min = [0, 1, 2].map((a) => Math.min(...axis(a)));
    const max = [0, 1, 2].map((a) => Math.max(...axis(a)));
    const pos = new Float32Array(g.positions);
    accessors.push({
      bufferView: add(pos, 34962),
      componentType: 5126,
      count: pos.length / 3,
      type: 'VEC3',
      min,
      max,
    });
    const nor = new Float32Array(g.normals);
    accessors.push({ bufferView: add(nor, 34962), componentType: 5126, count: nor.length / 3, type: 'VEC3' });
    const idx = new Uint16Array(g.indices);
    accessors.push({ bufferView: add(idx, 34963), componentType: 5123, count: idx.length, type: 'SCALAR' });
    const n = accessors.length;
    return { attributes: { POSITION: n - 3, NORMAL: n - 2 }, indices: n - 1, material };
  });
  const json = {
    asset: { version: '2.0', generator: 'Spacecraft scripts/catalogue/shapes.mjs', copyright },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'root', mesh: 0 }],
    meshes: [{ primitives }],
    materials: names.map((name) => ({
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [...linear(PALETTE[name].colour), 1],
        metallicFactor: 0,
        roughnessFactor: PALETTE[name].roughness,
      },
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - (text.length % 4), 0x20)]);
  const bin = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(text.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, text, binHeader, bin]);
}

// ---- Building blocks ----

/** Four square legs under a top, inset from the corners. */
const legs = (w, d, h, t, m, inset = 0) => [
  b(inset, 0, inset, inset + t, h, inset + t, m),
  b(w - inset - t, 0, inset, w - inset, h, inset + t, m),
  b(inset, 0, d - inset - t, inset + t, h, d - inset, m),
  b(w - inset - t, 0, d - inset - t, w - inset, h, d - inset, m),
];

/** Drawer fronts stacked on a carcass front at z = d, each with a short metal handle. */
const drawers = (x0, x1, y0, y1, count, d, m = 'woodDark') => {
  const parts = [];
  const gap = 20;
  const each = (y1 - y0 - gap * (count + 1)) / count;
  for (let i = 0; i < count; i++) {
    const lo = y0 + gap + i * (each + gap);
    parts.push(b(x0 + gap, lo, d - 10, x1 - gap, lo + each, d, m));
    const mid = (x0 + x1) / 2;
    parts.push(b(mid - 60, lo + each / 2 - 8, d - 12, mid + 60, lo + each / 2 + 8, d, 'metal'));
  }
  return parts;
};

/** A framed flat panel on the wall (picture, whiteboard): frame, then the panel just proud of it. */
const framed = (w, h, d, frame, panel, border = 30) => [
  b(0, 0, 0, w, h, d - 5, frame),
  b(border, border, d - 6, w - border, h - border, d, panel),
];

/** A sphere of radius r resting on the floor at (x, z), as stacked slices (cone frustums). */
const sphere = (x, z, r, m, slices = 12, seg = 24) => {
  const parts = [];
  for (let i = 0; i < slices; i++) {
    const a0 = Math.PI * (i / slices);
    const a1 = Math.PI * ((i + 1) / slices);
    const y0 = r - r * Math.cos(a0);
    const y1 = r - r * Math.cos(a1);
    parts.push(c(x, y0, z, r * Math.sin(a0), y1 - y0, m, { r2: r * Math.sin(a1), seg }));
  }
  return parts;
};

// ---- The generated models, by key (sizes W x D x H in mm, as in items.mjs) ----

export const SHAPES = {
  // The "Box" (ADR-119): a plain carton-coloured cube with a slightly darker lid band, a stand-in, not furniture.
  box: () => glb([b(0, 0, 0, 1000, 900, 1000, 'box'), b(-5, 900, -5, 1005, 1000, 1005, 'boxLid')]),

  // Construction (ADR-131): offered by the Build panel. Forms use `fabric`, so they take the chosen colour.
  columnRound: () =>
    glb([
      b(0, 0, 0, 300, 80, 300, 'plaster'),
      c(150, 80, 150, 115, 2240, 'plaster', { seg: 24 }),
      b(0, 2320, 0, 300, 2400, 300, 'plaster'),
    ]),
  columnSquare: () =>
    glb([
      b(0, 0, 0, 300, 100, 300, 'plaster'),
      b(25, 100, 25, 275, 2300, 275, 'plaster'),
      b(0, 2300, 0, 300, 2400, 300, 'plaster'),
    ]),
  fireplace: () =>
    glb([
      b(0, 0, 0, 350, 1050, 340, 'stone'),
      b(1050, 0, 0, 1400, 1050, 340, 'stone'),
      b(350, 800, 0, 1050, 1050, 340, 'stone'),
      b(350, 0, 0, 1050, 800, 80, 'soot'),
      b(350, 0, 80, 380, 800, 340, 'soot'),
      b(1020, 0, 80, 1050, 800, 340, 'soot'),
      b(380, 770, 80, 1020, 800, 340, 'soot'),
      b(0, 1050, 0, 1400, 1110, 400, 'woodDark'),
      b(250, 0, 340, 1150, 40, 400, 'stoneDark'),
      c(480, 90, 180, 50, 440, 'woodDark', { axis: 'x', seg: 8 }),
      c(500, 90, 270, 50, 400, 'woodDark', { axis: 'x', seg: 8 }),
      c(560, 170, 225, 45, 300, 'wood', { axis: 'x', seg: 8 }),
    ]),
  woodStove: () =>
    glb([
      ...legs(500, 435, 150, 40, 'black', 30),
      b(0, 150, 0, 500, 750, 435, 'metalDark'),
      b(0, 750, 0, 500, 780, 435, 'black'),
      b(90, 250, 435, 410, 650, 445, 'black'),
      b(130, 320, 445, 370, 610, 450, 'ember'),
      c(250, 780, 200, 70, 720, 'black'),
    ]),
  foldingScreen: () =>
    glb(
      [0, 1, 2].flatMap((i) => {
        const x0 = i * 505;
        const z0 = i % 2 ? 170 : 0;
        return [
          b(x0, 0, z0 + 5, x0 + 490, 1700, z0 + 25, 'woodDark'),
          b(x0 + 40, 140, z0, x0 + 450, 1660, z0 + 30, 'fabric'),
        ];
      }),
    ),
  formBox: () => glb([b(0, 0, 0, 500, 500, 500, 'fabric')]),
  formCylinder: () => glb([c(250, 0, 250, 250, 500, 'fabric', { seg: 32 })]),
  formSphere: () => glb(sphere(250, 250, 250, 'fabric')),
  formCone: () => glb([c(250, 0, 250, 250, 500, 'fabric', { r2: 0, seg: 32 })]),
  formPyramid: () =>
    glb([c(250, 0, 250, 250 * Math.SQRT2, 500, 'fabric', { r2: 0, seg: 4, start: Math.PI / 4 })]),

  // Bedroom
  chestOfDrawers: () =>
    glb([
      b(0, 60, 0, 800, 900, 440, 'wood'),
      ...legs(800, 440, 60, 50, 'woodDark', 20),
      ...drawers(0, 800, 60, 900, 4, 450),
    ]),
  dressingTable: () =>
    glb([
      b(0, 700, 0, 1000, 760, 450, 'wood'),
      ...legs(1000, 450, 700, 45, 'wood'),
      ...drawers(250, 750, 600, 700, 1, 450),
      b(300, 760, 20, 700, 1400, 50, 'wood'),
      b(330, 790, 50, 670, 1370, 56, 'glass'),
    ]),
  laundryBasket: () =>
    glb([c(225, 0, 225, 210, 600, 'wicker', { r2: 225 }), c(225, 560, 225, 230, 40, 'woodDark')]),
  shoeRack: () =>
    glb([
      b(0, 0, 0, 30, 500, 300, 'woodDark'),
      b(770, 0, 0, 800, 500, 300, 'woodDark'),
      ...[60, 260, 460].map((y) => b(30, y, 0, 770, y + 30, 300, 'wood')),
    ]),
  fullLengthMirror: () => glb(framed(500, 1600, 40, 'woodDark', 'glass', 35)),
  ironingBoard: () =>
    glb([
      b(0, 860, 0, 1200, 900, 380, 'linen'),
      b(1100, 862, 40, 1200, 898, 340, 'linen'),
      b(250, 0, 170, 290, 860, 210, 'metal'),
      b(850, 0, 170, 890, 860, 210, 'metal'),
      b(200, 0, 40, 340, 20, 340, 'metalDark'),
      b(800, 0, 40, 940, 20, 340, 'metalDark'),
    ]),
  clothesRail: () =>
    glb([
      b(0, 0, 0, 60, 30, 450, 'metalDark'),
      b(1140, 0, 0, 1200, 30, 450, 'metalDark'),
      c(30, 30, 225, 15, 1570, 'metal', { seg: 10 }),
      c(1170, 30, 225, 15, 1570, 'metal', { seg: 10 }),
      c(15, 1570, 225, 15, 1170, 'metal', { axis: 'x', seg: 10 }),
    ]),
  cot: () => {
    const parts = [b(0, 200, 0, 1300, 260, 700, 'linen'), ...legs(1300, 700, 900, 50, 'wood')];
    for (const z of [0, 650])
      parts.push(b(50, 850, z, 1250, 900, z + 50, 'wood'), b(50, 200, z, 1250, 240, z + 50, 'wood'));
    for (let x = 120; x < 1250; x += 110)
      for (const z of [10, 660]) parts.push(b(x, 240, z, x + 25, 850, z + 30, 'wood'));
    return glb(parts);
  },

  // Living
  endTable: () =>
    glb([
      b(0, 510, 0, 450, 550, 450, 'wood'),
      ...legs(450, 450, 510, 40, 'woodDark', 15),
      b(15, 150, 15, 435, 170, 435, 'wood'),
    ]),
  wallShelf: () =>
    glb([
      b(0, 160, 0, 800, 190, 220, 'wood'),
      b(120, 0, 0, 140, 160, 200, 'metalDark'),
      b(660, 0, 0, 680, 160, 200, 'metalDark'),
    ]),
  picture: () => glb(framed(600, 450, 30, 'woodDark', 'art')),
  largePicture: () => glb(framed(1000, 700, 30, 'black', 'artWarm', 25)),
  wallClock: () =>
    glb([
      c(175, 175, 0, 175, 35, 'black', { axis: 'z', seg: 24 }),
      c(175, 175, 35, 160, 5, 'board', { axis: 'z', seg: 24 }),
      b(170, 170, 40, 180, 290, 45, 'black'),
      b(170, 170, 40, 260, 180, 45, 'black'),
    ]),
  vase: () =>
    glb([c(90, 0, 90, 60, 220, 'artWarm', { r2: 90 }), c(90, 220, 90, 90, 130, 'artWarm', { r2: 45 })]),
  floorVase: () =>
    glb([
      c(150, 0, 150, 90, 450, 'pot', { r2: 150 }),
      c(150, 450, 150, 150, 200, 'pot', { r2: 70 }),
      c(150, 650, 150, 70, 50, 'pot', { r2: 80 }),
    ]),
  curtains: () => {
    const parts = [c(0, 2270, 20, 15, 1400, 'metalDark', { axis: 'x', seg: 10 })];
    // Two gathered panels: alternating slats front and back read as folds.
    for (const [x0, x1] of [
      [20, 520],
      [880, 1380],
    ]) {
      for (let x = x0, i = 0; x < x1; x += 50, i++)
        parts.push(b(x, 0, i % 2 ? 0 : 30, x + 50, 2250, i % 2 ? 40 : 70, 'fabric'));
    }
    return glb(parts);
  },
  rollerBlind: () =>
    glb([
      c(0, 1360, 25, 25, 1200, 'white', { axis: 'x', seg: 12 }),
      b(20, 40, 15, 1180, 1340, 35, 'linen'),
      b(20, 0, 10, 1180, 40, 40, 'white'),
    ]),
  radiator: () => {
    const parts = [b(0, 0, 0, 1000, 600, 40, 'white')];
    for (let x = 20; x < 1000; x += 60) parts.push(b(x, 20, 40, x + 40, 580, 100, 'white'));
    return glb(parts);
  },
  airConditioner: () =>
    glb([
      b(0, 40, 0, 900, 300, 230, 'white'),
      b(30, 0, 40, 870, 40, 250, 'white'),
      b(60, 20, 245, 840, 35, 250, 'metal'),
    ]),
  floorFan: () =>
    glb([
      c(200, 0, 200, 150, 30, 'metalDark', { seg: 20 }),
      c(200, 30, 200, 15, 830, 'metal', { seg: 10 }),
      c(200, 860, 150, 180, 100, 'metal', { axis: 'z', seg: 20 }),
      c(200, 860, 250, 40, 40, 'metalDark', { axis: 'z', seg: 12 }),
    ]),
  pouf: () => glb([c(250, 0, 250, 250, 400, 'fabric', { seg: 20 })]),
  floorCushion: () => glb([c(325, 0, 325, 325, 150, 'fabric', { seg: 20 })]),

  // Kitchen
  dishwasher: () =>
    glb([
      b(0, 0, 0, 600, 850, 600, 'white'),
      b(20, 740, 600, 580, 830, 610, 'metal'),
      b(150, 690, 600, 450, 715, 620, 'metalDark'),
    ]),
  builtInOven: () =>
    glb([
      b(0, 0, 0, 600, 600, 550, 'black'),
      b(40, 40, 550, 560, 470, 560, 'glass'),
      b(40, 500, 550, 560, 580, 560, 'metal'),
      b(100, 440, 560, 500, 460, 570, 'metal'),
    ]),
  kettle: () =>
    glb([
      c(90, 0, 110, 90, 200, 'metal', { r2: 75, seg: 16 }),
      b(75, 50, 190, 105, 230, 220, 'black'),
      b(80, 200, 10, 100, 215, 40, 'metal'),
    ]),
  pantryCupboard: () =>
    glb([
      b(0, 0, 0, 600, 2100, 580, 'wood'),
      b(20, 20, 580, 295, 2080, 600, 'woodDark'),
      b(305, 20, 580, 580, 2080, 600, 'woodDark'),
      b(270, 950, 595, 285, 1150, 600, 'metal'),
      b(315, 950, 595, 330, 1150, 600, 'metal'),
    ]),
  kitchenIsland: () =>
    glb([
      b(30, 0, 30, 1770, 860, 870, 'wood'),
      b(0, 860, 0, 1800, 900, 900, 'board'),
      ...drawers(30, 630, 60, 840, 3, 880),
      ...drawers(630, 1230, 60, 840, 3, 880),
      ...drawers(1230, 1770, 60, 840, 3, 880),
    ]),

  // Bathroom
  towelRail: () => {
    const parts = [c(30, 0, 40, 18, 800, 'metal', { seg: 10 }), c(470, 0, 40, 18, 800, 'metal', { seg: 10 })];
    for (let y = 120; y < 800; y += 110) parts.push(c(30, y, 40, 10, 440, 'metal', { axis: 'x', seg: 8 }));
    return glb(parts);
  },
  bathMat: () => glb([b(0, 0, 0, 800, 15, 500, 'linen')]),
  wallBasin: () =>
    glb([
      b(0, 60, 0, 500, 200, 400, 'white'),
      b(40, 170, 40, 460, 201, 360, 'board'),
      c(250, 200, 60, 12, 80, 'metal', { seg: 8 }),
    ]),

  // Office
  filingCabinet: () =>
    glb([b(0, 0, 0, 470, 1300, 610, 'metal'), ...drawers(0, 470, 0, 1300, 4, 620, 'metal')]),
  printer: () =>
    glb([
      b(0, 0, 0, 450, 200, 400, 'black'),
      b(60, 200, 40, 390, 250, 300, 'metalDark'),
      b(80, 120, 400, 370, 140, 400, 'metal'),
    ]),
  deskLamp: () =>
    glb([
      c(90, 0, 120, 80, 20, 'black', { seg: 16 }),
      b(80, 20, 110, 100, 330, 130, 'black'),
      b(80, 310, 110, 250, 330, 130, 'black'),
      c(250, 300, 120, 70, 150, 'black', { r2: 25, seg: 16 }),
    ]),
  whiteboard: () => glb(framed(1200, 900, 30, 'metal', 'board', 20)),

  // Decor
  ceilingLight: () =>
    glb([
      c(200, 0, 200, 200, 80, 'board', { r2: 160, seg: 24 }),
      c(200, 80, 200, 60, 20, 'white', { seg: 16 }),
    ]),
  indoorTree: () =>
    glb([
      c(200, 0, 200, 150, 350, 'pot', { r2: 200 }),
      c(200, 350, 200, 25, 500, 'woodDark', { seg: 8 }),
      c(200, 700, 200, 200, 500, 'plant', { r2: 120, seg: 10 }),
      c(200, 1150, 200, 150, 450, 'plant', { r2: 20, seg: 10 }),
    ]),
  roundMirror: () =>
    glb([
      c(300, 300, 0, 300, 30, 'woodDark', { axis: 'z', seg: 32 }),
      c(300, 300, 30, 270, 6, 'glass', { axis: 'z', seg: 32 }),
    ]),
  basket: () => glb([c(175, 0, 175, 150, 300, 'wicker', { r2: 175, seg: 16 })]),
  petBed: () =>
    glb([c(350, 0, 350, 350, 200, 'fabric', { seg: 24 }), c(350, 200, 350, 270, 1, 'linen', { seg: 24 })]),
  runnerRug: () => glb([b(0, 0, 0, 2400, 10, 800, 'fabric'), b(60, 10, 60, 2340, 12, 740, 'linen')]),

  // ---- Outdoor (PLAN section 21.8, ADR-151): sizes as in outdoor.mjs ----

  // Garden furniture
  gardenBench: () => {
    const parts = [
      b(40, 0, 480, 100, 650, 540, 'woodDark'),
      b(1400, 0, 480, 1460, 650, 540, 'woodDark'),
      b(40, 0, 0, 100, 850, 60, 'woodDark'),
      b(1400, 0, 0, 1460, 850, 60, 'woodDark'),
      b(20, 650, 0, 120, 680, 600, 'wood'),
      b(1380, 650, 0, 1480, 680, 600, 'wood'),
    ];
    for (let i = 0; i < 4; i++) parts.push(b(0, 420, 80 + i * 110, 1500, 450, 170 + i * 110, 'wood'));
    for (const y of [560, 700]) parts.push(b(100, y, 20, 1400, y + 80, 60, 'wood'));
    return glb(parts);
  },
  picnicTable: () =>
    glb([
      b(0, 720, 450, 1800, 750, 1050, 'wood'),
      b(0, 420, 0, 1800, 450, 300, 'wood'),
      b(0, 420, 1200, 1800, 450, 1500, 'wood'),
      ...[250, 1470].flatMap((x) => [
        b(x, 0, 700, x + 80, 720, 800, 'woodDark'),
        b(x, 380, 0, x + 80, 420, 1500, 'woodDark'),
        b(x, 0, 100, x + 80, 380, 180, 'woodDark'),
        b(x, 0, 1320, x + 80, 380, 1400, 'woodDark'),
      ]),
    ]),
  patioTable: () => {
    const chair = (x0, z0, x1, z1, back) => [
      b(x0, 430, z0, x1, 460, z1, 'metalDark'),
      b(...back, 'metalDark'),
      ...[
        [x0, z0],
        [x1 - 30, z0],
        [x0, z1 - 30],
        [x1 - 30, z1 - 30],
      ].map(([x, z]) => b(x, 0, z, x + 30, 430, z + 30, 'metalDark')),
    ];
    return glb([
      c(900, 720, 900, 500, 30, 'wood', { seg: 24 }),
      c(900, 0, 900, 40, 720, 'metalDark', { seg: 10 }),
      c(900, 0, 900, 250, 20, 'metalDark', { seg: 16 }),
      ...chair(675, 0, 1125, 450, [675, 460, 0, 1125, 900, 40]),
      ...chair(675, 1350, 1125, 1800, [675, 460, 1760, 1125, 900, 1800]),
      ...chair(0, 675, 450, 1125, [0, 460, 675, 40, 900, 1125]),
      ...chair(1350, 675, 1800, 1125, [1760, 460, 675, 1800, 900, 1125]),
    ]);
  },
  sunLounger: () =>
    glb([
      ...legs(700, 1900, 300, 40, 'metal', 40),
      b(0, 300, 650, 700, 340, 1900, 'wood'),
      b(30, 340, 660, 670, 400, 1890, 'fabric'),
      // The back rests at about 43 degrees, hinged where it meets the seat.
      turned(b(30, 340, 0, 670, 400, 650, 'fabric'), 'x', 43, [0, 370, 650]),
    ]),
  parasol: () =>
    glb([
      c(1350, 0, 1350, 250, 80, 'stone', { seg: 16 }),
      c(1350, 80, 1350, 25, 2220, 'metal', { seg: 8 }),
      c(1350, 1900, 1350, 1350, 500, 'canvas', { r2: 30, seg: 8 }),
    ]),
  barbecue: () =>
    glb([
      ...legs(600, 600, 650, 40, 'black', 0).map((p) => ({
        ...p,
        min: [p.min[0] + 300, ...p.min.slice(1)],
        max: [p.max[0] + 300, ...p.max.slice(1)],
      })),
      b(0, 780, 100, 300, 810, 500, 'wood'),
      b(900, 780, 100, 1200, 810, 500, 'wood'),
      b(300, 650, 150, 900, 950, 450, 'black'),
      c(300, 950, 300, 150, 600, 'black', { axis: 'x', seg: 12 }),
      c(300, 60, 560, 60, 30, 'black', { axis: 'z', seg: 12 }),
      c(900, 60, 560, 60, 30, 'black', { axis: 'z', seg: 12 }),
    ]),
  firePit: () =>
    glb([
      c(500, 0, 500, 500, 300, 'stone', { seg: 16, top: false }),
      c(500, 0, 500, 420, 260, 'soot', { seg: 16 }),
      b(300, 260, 470, 700, 320, 530, 'woodDark'),
      b(470, 280, 300, 530, 350, 700, 'woodDark'),
      c(500, 260, 500, 120, 60, 'ember', { seg: 8 }),
    ]),
  hammock: () =>
    glb([
      b(0, 0, 450, 3200, 80, 550, 'woodDark'),
      b(0, 0, 0, 100, 1200, 1000, 'woodDark'),
      b(3100, 0, 0, 3200, 1200, 1000, 'woodDark'),
      b(400, 500, 50, 2800, 560, 950, 'canvas'),
      b(300, 560, 50, 400, 620, 950, 'wood'),
      b(2800, 560, 50, 2900, 620, 950, 'wood'),
      turned(b(100, 1100, 480, 1100, 1120, 520, 'canvas'), 'z', -30, [100, 1110, 500]),
      turned(b(2100, 1100, 480, 3100, 1120, 520, 'canvas'), 'z', 30, [3100, 1110, 500]),
    ]),

  // Play
  swingSet: () => {
    const lean = 21.3;
    const leg = (x) => b(x, -150, 760, x + 100, 2050, 840, 'woodDark');
    return glb([
      c(0, 2050, 800, 50, 2600, 'woodDark', { axis: 'x', seg: 10 }),
      ...[0, 2500].flatMap((x) => [
        turned(leg(x), 'x', lean, [0, 2050, 800]),
        turned(leg(x), 'x', -lean, [0, 2050, 800]),
      ]),
      ...[600, 1600].flatMap((x) => [
        b(x, 440, 790, x + 15, 2000, 810, 'metal'),
        b(x + 385, 440, 790, x + 400, 2000, 810, 'metal'),
        b(x - 20, 400, 650, x + 420, 440, 950, x === 600 ? 'playRed' : 'playBlue'),
      ]),
    ]);
  },
  slide: () =>
    glb([
      ...legs(800, 600, 1400, 60, 'woodDark', 0),
      b(0, 1400, 0, 800, 1450, 600, 'wood'),
      b(0, 1450, 0, 40, 1800, 600, 'woodDark'),
      b(760, 1450, 0, 800, 1800, 600, 'woodDark'),
      b(0, 1750, 0, 800, 1800, 40, 'woodDark'),
      // The chute runs 2.2 m out and 1.2 m down, about 28.6 degrees.
      turned(b(100, 1400, 600, 700, 1440, 3106, 'playBlue'), 'x', 28.6, [0, 1420, 600]),
      turned(b(80, 1400, 600, 120, 1560, 3106, 'playBlue'), 'x', 28.6, [0, 1420, 600]),
      turned(b(680, 1400, 600, 720, 1560, 3106, 'playBlue'), 'x', 28.6, [0, 1420, 600]),
      b(100, 180, 2800, 700, 220, 3000, 'playBlue'),
      b(100, 0, 2850, 160, 180, 2950, 'playBlue'),
      b(640, 0, 2850, 700, 180, 2950, 'playBlue'),
    ]),
  trampoline: () => {
    const parts = [
      c(1500, 820, 1500, 1500, 60, 'playBlue', { seg: 24, top: false }),
      c(1500, 820, 1500, 1350, 70, 'black', { seg: 24 }),
    ];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      parts.push(
        c(1500 + 1430 * Math.cos(a), 0, 1500 + 1430 * Math.sin(a), 30, 820, 'metalDark', { seg: 8 }),
      );
    }
    return glb(parts);
  },
  sandpit: () =>
    glb([
      b(0, 0, 0, 1800, 250, 100, 'wood'),
      b(0, 0, 1700, 1800, 250, 1800, 'wood'),
      b(0, 0, 100, 100, 250, 1700, 'wood'),
      b(1700, 0, 100, 1800, 250, 1700, 'wood'),
      b(100, 0, 100, 1700, 200, 1700, 'sand'),
    ]),
  playhouse: () =>
    glb([
      b(50, 0, 50, 1250, 1050, 1250, 'playYellow'),
      b(450, 0, 1250, 850, 800, 1260, 'playRed'),
      ...gable(0, 1300, 0, 1300, 1050, 1600, 'playRed'),
    ]),

  // Structures
  gardenShed: () =>
    glb([
      b(50, 0, 50, 2350, 1900, 1750, 'wood'),
      b(900, 0, 1750, 1500, 1750, 1760, 'woodDark'),
      b(1700, 1000, 1750, 2100, 1400, 1760, 'glass'),
      ...gable(0, 2400, 0, 1800, 1900, 2300, 'roofTile'),
    ]),
  pergola: () => {
    const parts = [];
    for (const [x, z] of [
      [100, 100],
      [2750, 100],
      [100, 2750],
      [2750, 2750],
    ])
      parts.push(b(x, 0, z, x + 150, 2250, z + 150, 'wood'));
    parts.push(b(0, 2250, 100, 3000, 2400, 250, 'wood'), b(0, 2250, 2750, 3000, 2400, 2900, 'wood'));
    for (let x = 100; x <= 2850; x += 393) parts.push(b(x, 2400, 0, x + 60, 2500, 3000, 'wood'));
    return glb(parts);
  },
  gazebo: () =>
    glb([
      b(0, 0, 0, 3000, 150, 3000, 'wood'),
      ...[
        [150, 150],
        [2700, 150],
        [150, 2700],
        [2700, 2700],
      ].map(([x, z]) => b(x, 150, z, x + 150, 2300, z + 150, 'white')),
      b(150, 150, 150, 2850, 1000, 200, 'white'),
      b(150, 150, 150, 200, 1000, 2850, 'white'),
      b(2800, 150, 150, 2850, 1000, 2850, 'white'),
      c(1500, 2300, 1500, 2121, 700, 'roofTile', { r2: 0, seg: 4, start: Math.PI / 4 }),
    ]),
  carport: () => {
    const parts = [b(0, 2300, 0, 3000, 2400, 5500, 'metalDark')];
    for (const x of [0, 2900])
      for (const z of [0, 2700, 5400]) parts.push(b(x, 0, z, x + 100, 2300, z + 100, 'metal'));
    return glb(parts);
  },
  raisedBed: () =>
    glb([
      b(0, 0, 0, 2400, 400, 50, 'wood'),
      b(0, 0, 1150, 2400, 400, 1200, 'wood'),
      b(0, 0, 50, 50, 400, 1150, 'wood'),
      b(2350, 0, 50, 2400, 400, 1150, 'wood'),
      b(50, 0, 50, 2350, 350, 1150, 'soil'),
    ]),
  compostBin: () =>
    glb([
      c(400, 0, 400, 360, 850, 'bin', { r2: 300, seg: 16 }),
      c(400, 850, 400, 400, 50, 'bin', { r2: 320, seg: 16 }),
    ]),
  washingLine: () => {
    const parts = [
      c(1300, 0, 1300, 30, 1900, 'metal', { seg: 8 }),
      b(0, 1800, 1285, 2600, 1830, 1315, 'metal'),
      b(1285, 1800, 0, 1315, 1830, 2600, 'metal'),
    ];
    for (const r of [600, 900, 1200]) {
      parts.push(
        b(1300 - r, 1790, 1300 - r, 1300 + r, 1800, 1300 - r + 5, 'metalDark'),
        b(1300 - r, 1790, 1300 + r - 5, 1300 + r, 1800, 1300 + r, 'metalDark'),
        b(1300 - r, 1790, 1300 - r, 1300 - r + 5, 1800, 1300 + r, 'metalDark'),
        b(1300 + r - 5, 1790, 1300 - r, 1300 + r, 1800, 1300 + r, 'metalDark'),
      );
    }
    return glb(parts);
  },
  letterbox: () =>
    glb([
      b(150, 0, 100, 250, 900, 200, 'woodDark'),
      b(0, 900, 0, 400, 1200, 300, 'black'),
      b(120, 1100, 300, 280, 1120, 305, 'metal'),
    ]),

  // Pool and water
  hotTub: () =>
    glb([
      b(0, 0, 0, 2100, 900, 150, 'woodDark'),
      b(0, 0, 1950, 2100, 900, 2100, 'woodDark'),
      b(0, 0, 150, 150, 900, 1950, 'woodDark'),
      b(1950, 0, 150, 2100, 900, 1950, 'woodDark'),
      b(150, 0, 150, 1950, 400, 1950, 'white'),
      b(150, 400, 150, 1950, 780, 1950, 'water'),
    ]),
  aboveGroundPool: () =>
    glb([
      c(1800, 0, 1800, 1800, 1100, 'playBlue', { seg: 32, top: false }),
      c(1800, 0, 1800, 1740, 980, 'water', { seg: 32 }),
    ]),
  fountain: () =>
    glb([
      c(700, 0, 700, 700, 400, 'stone', { seg: 24, top: false }),
      c(700, 0, 700, 640, 340, 'water', { seg: 24 }),
      c(700, 0, 700, 100, 1000, 'stone', { seg: 12 }),
      c(700, 1000, 700, 150, 150, 'stone', { r2: 350, seg: 16 }),
      c(700, 1150, 700, 40, 150, 'stone', { r2: 15, seg: 8 }),
    ]),
  birdBath: () =>
    glb([
      c(250, 0, 250, 150, 60, 'stone', { seg: 16 }),
      c(250, 60, 250, 60, 560, 'stone', { seg: 12 }),
      c(250, 620, 250, 120, 125, 'stone', { r2: 250, seg: 16 }),
      c(250, 745, 250, 225, 5, 'water', { seg: 16 }),
    ]),

  // Lighting
  gardenLamp: () =>
    glb([
      c(200, 0, 200, 200, 150, 'black', { r2: 120, seg: 12 }),
      c(200, 150, 200, 40, 1950, 'black', { seg: 8 }),
      b(80, 2100, 80, 320, 2330, 320, 'lamp'),
      c(200, 2330, 200, 170, 70, 'black', { r2: 40, seg: 4, start: Math.PI / 4 }),
    ]),
  bollardLight: () =>
    glb([
      c(100, 0, 100, 100, 580, 'metalDark', { seg: 12 }),
      c(100, 580, 100, 95, 80, 'lamp', { seg: 12 }),
      c(100, 660, 100, 100, 40, 'metalDark', { seg: 12 }),
    ]),
  pathLight: () =>
    glb([
      c(75, 0, 75, 20, 330, 'black', { seg: 8 }),
      c(75, 330, 75, 45, 80, 'lamp', { seg: 10 }),
      c(75, 410, 75, 75, 40, 'black', { r2: 10, seg: 10 }),
    ]),

  // Vehicles
  car: () =>
    glb([
      b(0, 250, 0, 1800, 850, 4500, 'carBody'),
      b(120, 850, 1100, 1680, 1420, 3300, 'glass'),
      b(150, 1420, 1200, 1650, 1500, 3200, 'carBody'),
      b(200, 550, 4490, 500, 700, 4500, 'lamp'),
      b(1300, 550, 4490, 1600, 700, 4500, 'lamp'),
      b(200, 550, 0, 500, 700, 10, 'playRed'),
      b(1300, 550, 0, 1600, 700, 10, 'playRed'),
      ...[900, 3600].flatMap((z) => [
        c(0, 330, z, 330, 250, 'black', { axis: 'x', seg: 16 }),
        c(1550, 330, z, 330, 250, 'black', { axis: 'x', seg: 16 }),
      ]),
    ]),
  bicycle: () =>
    glb([
      c(275, 350, 350, 350, 50, 'black', { axis: 'x', seg: 20 }),
      c(275, 350, 1400, 350, 50, 'black', { axis: 'x', seg: 20 }),
      b(285, 330, 350, 315, 370, 1400, 'carBody'),
      b(285, 820, 520, 315, 860, 1360, 'carBody'),
      b(285, 350, 500, 315, 900, 530, 'carBody'),
      b(240, 900, 430, 360, 940, 620, 'black'),
      b(285, 350, 1350, 315, 1020, 1380, 'carBody'),
      b(0, 1020, 1340, 600, 1050, 1390, 'black'),
    ]),
};

/** A gable roof over x0..x1 with its ridge along x halfway across z0..z1, from the eaves at eaveY up to ridgeY. */
function gable(x0, x1, z0, z1, eaveY, ridgeY, m) {
  const zm = (z0 + z1) / 2;
  const rise = ridgeY - eaveY;
  const half = zm - z0;
  const length = Math.hypot(half, rise);
  const deg = (Math.atan2(rise, half) * 180) / Math.PI;
  return [
    turned(b(x0, ridgeY - 40, zm - length, x1, ridgeY, zm, m), 'x', -deg, [0, ridgeY, zm]),
    turned(b(x0, ridgeY - 40, zm, x1, ridgeY, zm + length, m), 'x', deg, [0, ridgeY, zm]),
    // The gable ends: a stack of thin boxes narrowing to the ridge.
    ...Array.from({ length: 8 }, (_, i) => {
      const y = eaveY + (rise * i) / 8;
      const inset = (half * i) / 8;
      return [
        b(x0 + 20, y, z0 + inset, x0 + 60, y + rise / 8, z1 - inset, m),
        b(x1 - 60, y, z0 + inset, x1 - 20, y + rise / 8, z1 - inset, m),
      ];
    }).flat(),
  ];
}
