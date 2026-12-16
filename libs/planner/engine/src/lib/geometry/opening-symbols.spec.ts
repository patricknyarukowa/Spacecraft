import type { RoomGeometry } from '@spacecraft/shared/models';
import { wallFrames } from './edit';
import { openingName, openingSymbol, svgArcPath } from './opening-symbols';
import { buildGeometry } from './shapes';

type Opening = RoomGeometry['openings'][number];

// A 4 m x 3 m room: w1 runs east along y = 0, its thickness to the south (n = (0, -1)), the room to the north.
const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);
const w1 = wallFrames(room)[0];

const door = (extra: Partial<Opening> = {}): Opening => ({
  id: 'd1',
  wallId: 'w1',
  type: 'door',
  offsetMm: 1000,
  widthMm: 900,
  heightMm: 2040,
  sillMm: 0,
  door: { hinge: 'left', swing: 'in' },
  ...extra,
});

const windowOf = (extra: Partial<Opening> = {}): Opening => ({
  id: 'o1',
  wallId: 'w1',
  type: 'window',
  offsetMm: 1000,
  widthMm: 1200,
  heightMm: 1200,
  sillMm: 900,
  ...extra,
});

describe('openingSymbol (ADR-123)', () => {
  it('covers the wall with a gap', () => {
    const symbol = openingSymbol(door(), w1);
    expect(symbol.gap).toEqual([
      { x: 1000, y: 1 },
      { x: 1900, y: 1 },
      { x: 1900, y: -101 },
      { x: 1000, y: -101 },
    ]);
  });

  it('opens a single door at 90 degrees into the room from its hinge, with its swing', () => {
    const left = openingSymbol(door(), w1);
    expect(left.lines).toEqual([
      [
        { x: 1000, y: 0 },
        { x: 1000, y: 900 },
      ],
    ]);
    expect(left.arcs).toEqual([
      { centre: { x: 1000, y: 0 }, from: { x: 1000, y: 900 }, to: { x: 1900, y: 0 }, radius: 900 },
    ]);

    const rightOut = openingSymbol(door({ door: { hinge: 'right', swing: 'out' } }), w1);
    expect(rightOut.lines).toEqual([
      [
        { x: 1900, y: -100 },
        { x: 1900, y: -1000 },
      ],
    ]);
    expect(rightOut.arcs[0]?.to).toEqual({ x: 1000, y: -100 });
  });

  it('opens a double door from both jambs to the middle', () => {
    const symbol = openingSymbol(door({ style: 'double', widthMm: 1600 }), w1);
    expect(symbol.lines).toEqual([
      [
        { x: 1000, y: 0 },
        { x: 1000, y: 800 },
      ],
      [
        { x: 2600, y: 0 },
        { x: 2600, y: 800 },
      ],
    ]);
    expect(symbol.arcs.map((a) => a.to)).toEqual([
      { x: 1800, y: 0 },
      { x: 1800, y: 0 },
    ]);
  });

  it('draws a sliding door as a panel slid towards its hinge side, with an arrow', () => {
    const symbol = openingSymbol(door({ style: 'sliding' }), w1);
    expect(symbol.arcs).toEqual([]);
    expect(symbol.lines[0]).toEqual([
      { x: 595, y: 40 },
      { x: 1495, y: 40 },
    ]);
    // The arrow points west, the way the panel opens.
    const [tail, head] = symbol.lines[1] ?? [];
    expect((head?.x ?? 0) < (tail?.x ?? 0)).toBe(true);
    expect(symbol.lines).toHaveLength(4);
    const atWallStart = openingSymbol(door({ style: 'sliding', offsetMm: 0 }), w1);
    expect(atWallStart.lines[0]?.[0].x).toBe(0);
  });

  it('draws windows as wall faces and glass, by style', () => {
    const casement = openingSymbol(windowOf(), w1);
    expect(casement.arcs).toEqual([]);
    expect(casement.lines).toEqual([
      [
        { x: 1000, y: 0 },
        { x: 2200, y: 0 },
      ],
      [
        { x: 1000, y: -100 },
        { x: 2200, y: -100 },
      ],
      [
        { x: 1000, y: -50 },
        { x: 2200, y: -50 },
      ],
      [
        { x: 1600, y: 0 },
        { x: 1600, y: -100 },
      ],
    ]);
    expect(openingSymbol(windowOf({ widthMm: 600 }), w1).lines).toHaveLength(3);
    expect(openingSymbol(windowOf({ style: 'fixed' }), w1).lines).toHaveLength(3);
    const sliding = openingSymbol(windowOf({ style: 'sliding' }), w1).lines;
    expect(sliding).toHaveLength(4);
    // Two sashes that overlap at the middle.
    expect((sliding[2]?.[1].x ?? 0) > (sliding[3]?.[0].x ?? 0)).toBe(true);
  });

  it('leaves a passage as a gap', () => {
    const passage: Opening = {
      id: 'p1',
      wallId: 'w1',
      type: 'passage',
      offsetMm: 0,
      widthMm: 1200,
      heightMm: 2100,
      sillMm: 0,
    };
    expect(openingSymbol(passage, w1)).toMatchObject({ lines: [], arcs: [], dashed: [] });
  });

  it("dashes an arched doorway's head across both wall faces, as it is overhead (ADR-131)", () => {
    const arch: Opening = {
      id: 'p1',
      wallId: 'w1',
      type: 'passage',
      offsetMm: 0,
      widthMm: 1200,
      heightMm: 2100,
      sillMm: 0,
      style: 'arch',
    };
    const symbol = openingSymbol(arch, w1);
    expect(symbol.lines).toEqual([]);
    // w1's room side is y = 0, its outside face y = -100.
    expect(symbol.dashed).toEqual([
      [
        { x: 0, y: 0 },
        { x: 1200, y: 0 },
      ],
      [
        { x: 0, y: -100 },
        { x: 1200, y: -100 },
      ],
    ]);
  });

  it('draws a garage door closed inside the opening, its tracks dashed into the room (ADR-131)', () => {
    const symbol = openingSymbol(door({ style: 'garage', offsetMm: 500, widthMm: 2400 }), w1);
    expect(symbol.arcs).toEqual([]);
    expect(symbol.lines).toEqual([
      [
        { x: 500, y: 50 },
        { x: 2900, y: 50 },
      ],
    ]);
    expect(symbol.dashed).toEqual([
      [
        { x: 540, y: 50 },
        { x: 540, y: 650 },
      ],
      [
        { x: 2860, y: 50 },
        { x: 2860, y: 650 },
      ],
    ]);
  });

  it('opens an entry door like a single door', () => {
    const entry = openingSymbol(door({ style: 'entry' }), w1);
    const single = openingSymbol(door(), w1);
    expect(entry).toEqual(single);
  });

  it('writes arcs for a y-down SVG, turning the right way', () => {
    const [left] = openingSymbol(door(), w1).arcs;
    const [right] = openingSymbol(door({ door: { hinge: 'right', swing: 'in' } }), w1).arcs;
    // Screen y is -plan y: from (1000, -900) clockwise down to (1900, 0); the right hinge turns the other way.
    expect(left && svgArcPath(left)).toBe('M 1000 -900 A 900 900 0 0 1 1900 0');
    expect(right && svgArcPath(right)).toBe('M 1900 -900 A 900 900 0 0 0 1000 0');
  });

  it('names openings by style, plain for a single door and a casement window', () => {
    expect(openingName({ type: 'door' })).toBe('Door');
    expect(openingName({ type: 'door', style: 'single' })).toBe('Door');
    expect(openingName({ type: 'door', style: 'double' })).toBe('Double door');
    expect(openingName({ type: 'door', style: 'sliding' })).toBe('Sliding door');
    expect(openingName({ type: 'window', style: 'casement' })).toBe('Window');
    expect(openingName({ type: 'window', style: 'fixed' })).toBe('Fixed window');
    expect(openingName({ type: 'passage' })).toBe('Doorway');
    expect(openingName({ type: 'passage', style: 'arch' })).toBe('Arched doorway');
    expect(openingName({ type: 'door', style: 'entry' })).toBe('Entry door');
    expect(openingName({ type: 'door', style: 'garage' })).toBe('Garage door');
  });
});
