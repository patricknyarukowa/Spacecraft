import { emptyScene } from '../scene/limits';
import { buildGeometry } from '../geometry/shapes';
import { openWall } from '../geometry/open-wall';
import type { RoomGeometry, SceneItem } from '@spacecraft/shared/models';
import { pointInPolygon } from '../geometry/math';
import type { HouseDocument } from '../house/document';
import { DEFAULT_HOUSE_FINISHES, EMPTY_GARDEN, type HouseRoom } from '../house/types';
import { boundsOf } from '../house/place';
import { roomPolygon } from '../scene/layout';
import {
  chooseScale,
  PAPER,
  planSheet,
  SCALES,
  scaleText,
  scheduleSheets,
  scheduleTables,
  type SheetOptions,
  sitePlanSheet,
} from './plan-sheet';
import { houseSchedule } from './schedule';
import { placeText, type PolygonMark, type Sheet, type TextMark } from './sheet';
import { frontDirection, roomViewpoint, standoutRooms } from './viewpoint';

type Opening = RoomGeometry['openings'][number];

const opening = (id: string, wallId: string, type: string, offsetMm: number, widthMm: number): Opening => ({
  id,
  wallId,
  type,
  offsetMm,
  widthMm,
  heightMm: type === 'window' ? 1200 : 2040,
  sillMm: type === 'window' ? 900 : 0,
  door: type === 'door' ? { hinge: 'left', swing: 'in' } : null,
});

function room(id: string, w: number, d: number, x = 0, level = 0, openings: Opening[] = []): HouseRoom {
  const geometry = buildGeometry({ kind: 'rectangle', widthMm: w, depthMm: d }, 2500, []);
  return {
    id,
    name: `Room ${id}`,
    floorLevel: level,
    x,
    y: 0,
    rotationDeg: 0,
    geometry: { ...geometry, openings },
  };
}

function house(...rooms: HouseRoom[]): HouseDocument {
  return {
    layout: {
      schemaVersion: 2,
      floors: [
        { level: 0, name: 'Ground floor', heightMm: 2750 },
        { level: 1, name: 'First floor', heightMm: 2750 },
      ],
      stairs: [],
      roofs: [],
    },
    rooms,
    scenes: Object.fromEntries(rooms.map((r) => [r.id, emptyScene()])),
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: EMPTY_GARDEN,
  };
}

const item = (id: string, x: number, y: number, w = 600, d = 600, h = 700): SceneItem => ({
  id,
  catalogueItemId: 'c',
  variant: null,
  position: { x, y, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w, d, h },
  locked: false,
});

const options: SheetOptions = {
  paper: 'a3',
  units: 'metric',
  projectName: 'Rose Cottage',
  versionName: 'Current state',
  date: '25 December 2026',
  showFurniture: true,
  itemName: () => 'Sofa',
  sheetNumber: 1,
  sheetCount: 2,
};

const texts = (sheet: Sheet): string[] =>
  sheet.marks.filter((m): m is TextMark => m.kind === 'text').map((m) => m.text);
const polygons = (sheet: Sheet): PolygonMark[] =>
  sheet.marks.filter((m): m is PolygonMark => m.kind === 'polygon');

describe('the schedule', () => {
  it('numbers doors and windows through the house, and leaves out removed walls and empty floors', () => {
    const a = room('a', 4000, 3000, 0, 0, [
      opening('o1', 'w1', 'window', 500, 1200),
      opening('o2', 'w1', 'door', 2500, 900),
    ]);
    const b = room('b', 4000, 3000, 0, 1, [opening('o1', 'w2', 'door', 500, 800)]);
    const open = { ...b, geometry: openWall(b.geometry, 'w3')?.geometry ?? b.geometry };
    const [ground, first] = houseSchedule(house(a, open));
    expect(ground.openings.map((o) => o.tag)).toEqual(['W1', 'D1']);
    expect(ground.openings[0]).toMatchObject({ sillMm: 900, widthMm: 1200, roomName: 'Room a' });
    expect(ground.openings[1].sillMm).toBeNull();
    expect(first.openings.map((o) => o.tag)).toEqual(['D2']);
    expect(ground.areaMm2).toBe(12_000_000);
    expect(houseSchedule(house(a))).toHaveLength(1);
  });
});

describe('a floor plan sheet', () => {
  const doc = house(
    room('a', 5000, 4000, 0, 0, [opening('o1', 'w1', 'window', 1000, 1500)]),
    room('b', 3000, 4000, 5100, 0, [opening('o1', 'w4', 'door', 1000, 800)]),
  );

  it('is drawn at a standard scale, to that scale, inside its frame', () => {
    const sheet = planSheet(doc, 0, options);
    expect(sheet).toMatchObject({ widthMm: 420, heightMm: 297, title: 'Ground floor plan' });
    expect(texts(sheet)).toContain('Scale 1:50 at A3');
    // The floor of room a, 5 by 4 m at 1:50.
    const floors = polygons(sheet).filter((p) => p.fill === '#ffffff' && !p.stroke);
    const b = boundsOf(floors[0].points);
    expect(b.maxX - b.minX).toBeCloseTo(100, 6);
    expect(b.maxY - b.minY).toBeCloseTo(80, 6);
    for (const mark of sheet.marks) {
      for (const p of mark.kind === 'text' ? [mark.at] : mark.points) {
        expect(p.x).toBeGreaterThan(9.9);
        expect(p.x).toBeLessThan(410.1);
        expect(p.y).toBeGreaterThan(9.9);
        expect(p.y).toBeLessThan(287.1);
      }
    }
  });

  it('writes room names, sizes and areas, wall lengths, opening positions and the overall size', () => {
    const all = texts(planSheet(doc, 0, options));
    expect(all).toEqual(expect.arrayContaining(['Room a', '20.0 m²', '5.00 m × 4.00 m', '32.0 m²']));
    // Along the front: 1 m of wall, the 1.5 m window, 2.5 m of wall; then 8.3 m over everything.
    expect(all).toEqual(expect.arrayContaining(['1.00', '1.50', '2.50', '8.30', '4.20']));
    expect(all).toEqual(expect.arrayContaining(['W1', 'D1', 'Rose Cottage', 'Drawing 1 of 2']));
  });

  it('uses feet and inches and imperial scales when asked', () => {
    const all = texts(planSheet(doc, 0, { ...options, units: 'imperial' }));
    expect(all).toContain('Scale 1:48 (1/4″ = 1′) at A3');
    expect(all).toContain('16′ 5″');
    expect(all.some((t) => t.includes(' m'))).toBe(false);
  });

  it('shows furniture only when asked', () => {
    const furnished = {
      ...doc,
      scenes: { ...doc.scenes, a: { ...emptyScene(), items: [item('i1', 0, 0, 2000, 900)] } },
    };
    expect(texts(planSheet(furnished, 0, options))).toContain('Sofa');
    expect(texts(planSheet(furnished, 0, { ...options, showFurniture: false }))).not.toContain('Sofa');
  });

  it('shows a stair going up on its floor and down on the one above', () => {
    const up = room('up', 5000, 4000, 0, 1);
    const stair = {
      id: 's1',
      level: 0,
      type: 'straight' as const,
      x: 0,
      y: 0,
      rotationDeg: 0,
      widthMm: 900,
      turn: 'left' as const,
      handrails: 'both' as const,
      colour: '#B08D62',
    };
    const two = house(room('a', 5000, 4000), up);
    const withStair = { ...two, layout: { ...two.layout, stairs: [stair] } };
    expect(texts(planSheet(withStair, 0, options))).toContain('UP');
    expect(texts(planSheet(withStair, 0, options))).not.toContain('DN');
    expect(texts(planSheet(withStair, 1, options))).toContain('DN');
  });

  it('takes the biggest scale that fits, and copes with something enormous', () => {
    const space = { w: 200, h: 100 };
    expect(chooseScale(10_000, 5_000, space, 'metric')).toBe(50);
    expect(chooseScale(10_001, 5_000, space, 'metric')).toBe(75);
    expect(chooseScale(9_000_000, 10, space, 'metric')).toBe(45_000);
    expect(scaleText(125, 'metric')).toBe('1:125');
    for (const scales of Object.values(SCALES)) expect([...scales].sort((a, b) => a - b)).toEqual(scales);
  });

  it('says how much of a very long list is only in the full one', () => {
    const many = Array.from({ length: 90 }, (_, i) => room(`r${i}`, 2000, 2000, i * 2100));
    const all = texts(planSheet(house(...many), 0, { ...options, paper: 'a4' }));
    expect(all.some((t) => /^\d+ more in the list of rooms, doors and windows$/.test(t))).toBe(true);
  });
});

describe('the site plan', () => {
  it('needs a plot, and shows its sides and area', () => {
    const doc = house(room('a', 5000, 4000));
    expect(sitePlanSheet(doc, options)).toBeNull();
    const outline = [
      { x: -8000, y: -8000 },
      { x: 12000, y: -8000 },
      { x: 12000, y: 9000 },
      { x: -8000, y: 9000 },
    ];
    const plotted: HouseDocument = {
      ...doc,
      layout: {
        ...doc.layout,
        plot: { outline, ground: { mode: 'flat', points: [], cover: 'grass', areas: [] } },
      },
    };
    const sheet = sitePlanSheet(plotted, options) as Sheet;
    expect(texts(sheet)).toEqual(expect.arrayContaining(['Site plan', '20.00', '17.00', '340.0 m²']));
  });
});

describe('the list of rooms, doors and windows', () => {
  it('goes over as many A4 pages as it needs, with its headings again', () => {
    const many = Array.from({ length: 60 }, (_, i) => room(`r${i}`, 2000, 2000, i * 2100));
    const pages = scheduleSheets(house(...many), 'metric');
    expect(pages.length).toBe(3);
    expect(texts(pages[1])).toEqual(expect.arrayContaining(['Rooms, continued', 'Area']));
    expect(pages.flatMap(texts).filter((t) => t.startsWith('Room r'))).toHaveLength(60);
    for (const page of pages) {
      for (const m of page.marks) if (m.kind === 'text') expect(m.at.y).toBeLessThan(PAPER.a4.heightMm - 15);
    }
    expect(scheduleTables(house(...many), 'metric')).toHaveLength(1);
  });
});

describe('text on a sheet', () => {
  const mark: TextMark = {
    kind: 'text',
    at: { x: 100, y: 50 },
    text: 'x',
    sizeMm: 4,
    font: 'regular',
    colour: '#000000',
    align: 'center',
    angleDeg: 0,
    maxWidthMm: 10,
  };
  it('shrinks to its width and starts where its alignment says, turned text reading upwards', () => {
    expect(placeText(mark, 20)).toMatchObject({ sizeMm: 2, widthMm: 10, start: { x: 95, y: 50 } });
    const up = placeText({ ...mark, angleDeg: 90 }, 10);
    expect(up.start.x).toBeCloseTo(100);
    expect(up.start.y).toBeCloseTo(55);
  });
});

describe('what the pictures show', () => {
  it('ranks rooms by furniture, then size', () => {
    const doc = house(
      room('hall', 6000, 4000),
      room('bed', 3000, 3000),
      room('tiny', 1000, 1000),
      room('big', 9000, 9000),
    );
    const scenes = {
      ...doc.scenes,
      bed: { ...emptyScene(), items: Array.from({ length: 9 }, (_, i) => item(`i${i}`, 0, 0)) },
    };
    expect(standoutRooms({ ...doc, scenes }, 3).map((r) => r.id)).toEqual(['big', 'bed', 'hall']);
  });

  it('stands inside the room, away from a tall wardrobe, looking across it', () => {
    const r = room('a', 5000, 4000);
    const b = boundsOf(roomPolygon(r.geometry));
    const plain = roomViewpoint(r, emptyScene());
    expect(pointInPolygon(plain.eye, roomPolygon(r.geometry))).toBe(true);
    const wardrobes = [
      item('i1', b.minX + 500, b.minY + 400, 1000, 600, 2000),
      item('i2', b.maxX - 500, b.minY + 400, 1000, 600, 2000),
      item('i3', b.maxX - 500, b.maxY - 400, 1000, 600, 2000),
    ];
    const { eye } = roomViewpoint(r, { ...emptyScene(), items: wardrobes });
    expect(eye.x).toBeLessThan((b.minX + b.maxX) / 2);
    expect(eye.y).toBeGreaterThan((b.minY + b.maxY) / 2);
  });

  it('faces the house from its front door, or from the south without one', () => {
    expect(frontDirection(house(room('a', 4000, 3000)))).toEqual({ x: 0, y: -1 });
    const doors = [
      { ...opening('o1', 'w1', 'door', 500, 2400), style: 'garage' },
      opening('o2', 'w2', 'door', 500, 900),
    ];
    const n = frontDirection(house(room('a', 4000, 3000, 0, 0, doors)));
    expect(n.x).toBeCloseTo(1);
    expect(n.y).toBeCloseTo(0);
  });
});
