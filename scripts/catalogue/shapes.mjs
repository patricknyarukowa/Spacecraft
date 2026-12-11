// Simple catalogue models drawn by our own script (ADR-118, ADR-119): boxes and cylinders in the same matte, low-poly
// style as the Kenney models, written as GLB without any dependency. Sizes are in metres; the planner scales every
// model to its item's size, so only the proportions matter.

/** sRGB hex to glTF's linear colour factor. */
export const linear = (hex) =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return +(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).toFixed(4);
  });

/** A box from `min` to `max` ([x, y, z], y up): 24 vertices so each face has its own flat normal. */
function box(min, max) {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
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
  const positions = [];
  const normals = [];
  const indices = [];
  for (const [normal, corners] of faces) {
    const base = positions.length / 3;
    for (const c of corners) {
      positions.push(...c);
      normals.push(...normal);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices };
}

/** An upright cylinder: `segments` flat sides (low-poly), centred on [x, z], from y0 to y1. */
function cylinder([x, z], radius, y0, y1, segments = 16) {
  const positions = [];
  const normals = [];
  const indices = [];
  const at = (i) => {
    const a = (i / segments) * Math.PI * 2;
    return [Math.cos(a), Math.sin(a)];
  };
  for (let i = 0; i < segments; i++) {
    const [c0, s0] = at(i);
    const [c1, s1] = at(i + 1);
    const [cm, sm] = at(i + 0.5);
    const base = positions.length / 3;
    positions.push(x + radius * c0, y0, z + radius * s0, x + radius * c1, y0, z + radius * s1);
    positions.push(x + radius * c1, y1, z + radius * s1, x + radius * c0, y1, z + radius * s0);
    for (let k = 0; k < 4; k++) normals.push(cm, 0, sm);
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  for (const [y, ny] of [
    [y1, 1],
    [y0, -1],
  ]) {
    const centre = positions.length / 3;
    positions.push(x, y, z);
    normals.push(0, ny, 0);
    for (let i = 0; i < segments; i++) {
      const [c, s] = at(i);
      positions.push(x + radius * c, y, z + radius * s);
      normals.push(0, ny, 0);
    }
    for (let i = 0; i < segments; i++) {
      const a = centre + 1 + i;
      const b = centre + 1 + ((i + 1) % segments);
      indices.push(...(ny > 0 ? [centre, b, a] : [centre, a, b]));
    }
  }
  return { positions, normals, indices };
}

/**
 * A GLB with one node per part. `parts`: `{ box: [min, max] }` or `{ cylinder: [[x, z], radius, y0, y1, segments?] }`,
 * each with a `material` named in `materials` (`{ colour: '#RRGGBB', roughness }`).
 */
export function glb(parts, materials, copyright) {
  const names = Object.keys(materials);
  const chunks = [];
  let offset = 0;
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const add = (typed, target) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    chunks.push(padded);
    offset += padded.length;
    return bufferViews.length - 1;
  };
  for (const part of parts) {
    const shape = part.box ? box(...part.box) : cylinder(...part.cylinder);
    const pos = new Float32Array(shape.positions);
    const min = [0, 1, 2].map((a) => Math.min(...shape.positions.filter((_, i) => i % 3 === a)));
    const max = [0, 1, 2].map((a) => Math.max(...shape.positions.filter((_, i) => i % 3 === a)));
    accessors.push({
      bufferView: add(pos, 34962),
      componentType: 5126,
      count: pos.length / 3,
      type: 'VEC3',
      min,
      max,
    });
    const position = accessors.length - 1;
    const nor = new Float32Array(shape.normals);
    accessors.push({ bufferView: add(nor, 34962), componentType: 5126, count: nor.length / 3, type: 'VEC3' });
    const normal = accessors.length - 1;
    const idx = new Uint16Array(shape.indices);
    accessors.push({ bufferView: add(idx, 34963), componentType: 5123, count: idx.length, type: 'SCALAR' });
    const material = names.indexOf(part.material);
    if (material < 0) throw new Error(`Unknown material ${part.material}`);
    meshes.push({
      primitives: [
        { attributes: { POSITION: position, NORMAL: normal }, indices: accessors.length - 1, material },
      ],
    });
  }
  const json = {
    asset: { version: '2.0', generator: 'Spacecraft scripts/catalogue/shapes.mjs', copyright },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'root', children: meshes.map((_, i) => i + 1) }, ...meshes.map((_, i) => ({ mesh: i }))],
    meshes,
    materials: names.map((name) => ({
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [...linear(materials[name].colour), 1],
        metallicFactor: 0,
        roughnessFactor: materials[name].roughness,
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

/**
 * The generated models, by key. The "Box" (ADR-119) is a plain carton-coloured cube with a slightly darker lid band,
 * so it reads as a stand-in rather than furniture.
 */
export const SHAPES = {
  box: () =>
    glb(
      [
        {
          box: [
            [0, 0, 0],
            [1, 0.9, 1],
          ],
          material: 'box',
        },
        {
          box: [
            [-0.005, 0.9, -0.005],
            [1.005, 1, 1.005],
          ],
          material: 'boxLid',
        },
      ],
      { box: { colour: '#D9CDB8', roughness: 0.9 }, boxLid: { colour: '#C4B59C', roughness: 0.9 } },
      'Spacecraft, generated shape. Original work.',
    ),
};
