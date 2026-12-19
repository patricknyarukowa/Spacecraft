import { crc32, deflateSync } from 'node:zlib';

/** A minimal, valid, self-contained glTF 2.0 binary: one triangle, JSON chunk plus a BIN chunk. */
export function glb(): Buffer {
  const json = JSON.stringify({
    asset: { version: '2.0' },
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
  });
  const jsonBytes = pad(Buffer.from(json, 'utf8'), 0x20);
  const bin = pad(Buffer.alloc(36), 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBytes.length + 8 + bin.length, 8);
  return Buffer.concat([
    header,
    chunkHeader(jsonBytes.length, 0x4e4f534a),
    jsonBytes,
    chunkHeader(bin.length, 0x004e4942),
    bin,
  ]);
}

/** A real PNG (solid warm grey) built by hand, so the server's decoder and re-encoder actually run. */
export function png(width = 64, height = 48): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row.set([200, 191, 176], 1 + x * 3);
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A floor plan we draw ourselves for Find rooms (PLAN 22.6), the same house as the server's two-room test: at 10 mm a
 * pixel, a 4 m and a 3 m bay, 3.5 m deep (wall centre lines), 230 mm outside walls and a 110 mm wall between them
 * with a 820 mm door (leaf and swing arc). Inside faces: 3.83 x 3.27 m and 2.83 x 3.27 m. 1200 x 850 px, grey.
 */
export function twoRoomPlanPng(): Buffer {
  const width = 1200;
  const height = 850;
  const pixels = Buffer.alloc(width * height, 255);
  const fill = (x1: number, y1: number, x2: number, y2: number, shade = 0) => {
    for (let y = Math.max(0, Math.round(y1)); y < Math.min(height, Math.round(y2)); y++) {
      pixels.fill(
        shade,
        y * width + Math.max(0, Math.round(x1)),
        y * width + Math.min(width, Math.round(x2)),
      );
    }
  };
  const [left, middle, right, top, bottom] = [250, 650, 950, 250, 600];
  const outside = 23 / 2;
  const inside = 11 / 2;
  fill(left - outside, top - outside, right + outside, top + outside); // north
  fill(left - outside, bottom - outside, right + outside, bottom + outside); // south
  fill(left - outside, top - outside, left + outside, bottom + outside); // west
  fill(right - outside, top - outside, right + outside, bottom + outside); // east
  fill(middle - inside, top, middle + inside, bottom); // between the rooms
  // The door: a gap in the middle wall from y 380 to 462, its leaf open into the west room and its swing.
  const [hingeY, door] = [380, 82];
  fill(middle - inside - 1, hingeY, middle + inside + 1, hingeY + door, 255);
  fill(middle - door, hingeY - 1, middle, hingeY + 1);
  for (let a = 0; a <= 900; a++) {
    const t = (a / 900) * (Math.PI / 2);
    const x = Math.round(middle - door * Math.cos(t));
    const y = Math.round(hingeY + door * Math.sin(t));
    pixels[y * width + x] = 0;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = Buffer.concat(
    Array.from({ length: height }, (_, y) =>
      Buffer.concat([Buffer.from([0]), pixels.subarray(y * width, (y + 1) * width)]),
    ),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed) >>> 0, 0);
  return Buffer.concat([length, typed, crc]);
}

function chunkHeader(length: number, type: number): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(length, 0);
  header.writeUInt32LE(type, 4);
  return header;
}

function pad(bytes: Buffer, fill: number): Buffer {
  const remainder = bytes.length % 4;
  return remainder === 0 ? bytes : Buffer.concat([bytes, Buffer.alloc(4 - remainder, fill)]);
}

/**
 * A "room photo" for the photo flow: a 1600 x 1200 checkerboard in one colour, sharp and big enough to pass the photo
 * check. The E2E API runs the fake vision (Reconstruction:Vision=Fake), which picks objects by the dominant colour:
 * red finds a bed and a wardrobe, green a sofa and a door. Mirrors TestFiles.RoomPhoto in the integration tests.
 */
export function roomPhoto(r: number, g: number, b: number, width = 1600, height = 1200): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const cell = 48;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const shade = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 1 ? 0.55 : 1;
      row.set([Math.floor(r * shade), Math.floor(g * shade), Math.floor(b * shade)], 1 + x * 3);
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
