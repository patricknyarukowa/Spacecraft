import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  buildGeometry,
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  type GardenFence,
  type GardenPool,
  type GardenSurface,
  type HouseDocument,
  pixelToPlan,
} from '@spacecraft/planner/engine';
import { beforeEach, describe, expect, it } from 'vitest';
import { gardenDifferences } from './garden-differences';
import type { HouseEditorSelection } from './house-editor.store';
import { houseDifferences } from './house-differences';
import { HouseOutdoorInspector, type GardenShapeChange } from './house-outdoor-inspector';
import { backdropTransform, HousePlanView, type HousePlanGesture, snapDrawPoint } from './house-plan-view';

const FENCE: GardenFence = {
  id: 'fe1',
  style: 'picket',
  points: [
    { x: -2000, y: -2000 },
    { x: 8000, y: -2000 },
  ],
  heightMm: 1200,
  colour: '#FFFFFF',
  gates: [{ id: 'ga1', type: 'single', atMm: 5000, widthMm: 1000 }],
};
const DECK: GardenSurface = {
  id: 'sf1',
  material: 'decking',
  outline: [
    { x: 5000, y: 0 },
    { x: 8000, y: 0 },
    { x: 8000, y: 3000 },
    { x: 5000, y: 3000 },
  ],
  raisedMm: 0,
  edging: false,
};
const POOL: GardenPool = {
  id: 'po1',
  kind: 'pool',
  shape: 'rectangle',
  x: 2000,
  y: 7000,
  widthMm: 4000,
  lengthMm: 8000,
  rotationDeg: 90,
  outline: [],
  depthMm: 1500,
  deepEndMm: null,
  surroundMm: 1000,
  surround: 'paving-sandstone',
  rimMm: 0,
};

function house(mode: 'flat' | 'sloped'): HouseDocument {
  return {
    layout: {
      schemaVersion: 2,
      floors: [
        { level: 0, name: 'Ground floor', heightMm: 2800 },
        { level: 1, name: 'First floor', heightMm: 2800 },
      ],
      stairs: [],
      roofs: [],
      plot: {
        outline: [
          { x: -5000, y: -5000 },
          { x: 10000, y: -5000 },
          { x: 10000, y: 12000 },
          { x: -5000, y: 12000 },
        ],
        ground: {
          mode,
          points: [{ id: 'h1', x: 9000, y: 11000, heightMm: 1500 }],
          cover: 'grass',
          areas: [],
        },
      },
    },
    rooms: [
      {
        id: 'a',
        name: 'Lounge',
        floorLevel: 0,
        x: 0,
        y: 0,
        rotationDeg: 0,
        geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }),
      },
    ],
    scenes: {},
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: {
      ...EMPTY_GARDEN,
      fences: [FENCE],
      surfaces: [DECK],
      pools: [POOL],
      items: [
        {
          id: 'i1',
          catalogueItemId: 'c-tree',
          position: { x: 7000, y: 9000 },
          rotationDeg: 0,
          elevationMm: 0,
          dimensionsMm: { w: 3000, d: 3000, h: 6000 },
          locked: false,
          variantId: null,
          label: null,
        },
      ],
      paths: [
        {
          id: 'pa1',
          material: 'gravel',
          points: [
            { x: 2000, y: -4000 },
            { x: 2000, y: -500 },
          ],
          widthMm: 1200,
        },
      ],
    },
  } as unknown as HouseDocument;
}

describe('snapDrawPoint', () => {
  it('snaps to 100 mm and squares up with the point before within 8 degrees', () => {
    expect(snapDrawPoint({ x: 1234, y: -567 }, null)).toEqual({ x: 1200, y: -600 });
    // Nearly east of the last point: level with it.
    expect(snapDrawPoint({ x: 5000, y: 380 }, { x: 0, y: 0 })).toEqual({ x: 5000, y: 0 });
    // Nearly north: in line with it.
    expect(snapDrawPoint({ x: -420, y: 6000 }, { x: 0, y: 0 })).toEqual({ x: 0, y: 6000 });
    // A real diagonal stays.
    expect(snapDrawPoint({ x: 3000, y: 3000 }, { x: 0, y: 0 })).toEqual({ x: 3000, y: 3000 });
  });
});

describe('backdropTransform', () => {
  it('draws each image pixel where the engine puts it on the plan, for every quarter turn', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      const frame = { widthPx: 2000, heightPx: 1500, rotation, mmPerPixel: 12.5 };
      const [a, b, c, d, e, f] = backdropTransform({ href: 'x', ...frame })
        .replace(/^matrix\(|\)$/g, '')
        .split(' ')
        .map(Number);
      for (const p of [
        { x: 0, y: 0 },
        { x: 2000, y: 0 },
        { x: 350, y: 1200 },
      ]) {
        const q = pixelToPlan(p, frame);
        expect([a * p.x + c * p.y + e, b * p.x + d * p.y + f]).toEqual([q.x, q.y]);
      }
    }
  });
});

describe('HousePlanView outdoors', () => {
  let fixture: ComponentFixture<HousePlanView>;
  let selected: (HouseEditorSelection | null)[];
  let gestures: HousePlanGesture[];

  const el = () => fixture.nativeElement as HTMLElement;
  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
  };
  /** jsdom has no layout: screen position = house position with y flipped. */
  const flatScreen = () => {
    const svg = el().querySelector('svg') as SVGSVGElement;
    const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => identity };
    svg.getScreenCTM = () => identity as unknown as DOMMatrix;
  };
  const pointer = (target: Element | null, type: string, x: number, y: number) =>
    (type === 'pointerdown' ? target : el().querySelector('svg'))?.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: -y, button: 0 }), {
        pointerId: 1,
      }),
    );

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    fixture = TestBed.createComponent(HousePlanView);
    fixture.componentRef.setInput('house', house('flat'));
    fixture.componentRef.setInput('catalogue', new Map([['c-tree', { name: 'Oak tree' }]]));
    selected = [];
    gestures = [];
    fixture.componentInstance.selected.subscribe((s) => selected.push(s));
    fixture.componentInstance.gesture.subscribe((g) => gestures.push(g));
    await render();
  });

  it('says when its framing changes, so the ring round the selection follows', async () => {
    let changes = 0;
    fixture.componentInstance.viewChanged.subscribe(() => changes++);
    // A plot twice the size frames the plan afresh.
    const doc = house('flat');
    const plot = doc.layout.plot;
    if (!plot) throw new Error('no plot');
    fixture.componentRef.setInput('house', {
      ...doc,
      layout: {
        ...doc.layout,
        plot: { ...plot, outline: plot.outline.map((p) => ({ x: p.x * 2, y: p.y * 2 })) },
      },
    });
    await render();
    expect(changes).toBeGreaterThan(0);
  });

  it('draws the plot and the garden on the ground floor, named for screen readers', () => {
    expect(el().querySelectorAll('[data-garden]')).toHaveLength(4);
    const labels = [...el().querySelectorAll('[data-garden]')].map((g) => g.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Decking',
      'Pool',
      'Gravel path, 3.50 m long',
      'Picket fence, 10.00 m long, 1 gate',
    ]);
    expect(el().querySelector('[aria-label^="Oak tree in the garden"]')).not.toBeNull();
    expect(el().querySelectorAll('.gate')).toHaveLength(1);
    // Flat ground: no height points.
    expect(el().querySelectorAll('[data-height]')).toHaveLength(0);
  });

  it('shows height points on sloped ground, and on another floor only the plot, faded', async () => {
    fixture.componentRef.setInput('house', house('sloped'));
    await render();
    expect(el().querySelector('[data-height="h1"]')?.getAttribute('aria-label')).toBe(
      'Height point, +1.50 m',
    );
    fixture.componentRef.setInput('level', 1);
    await render();
    expect(el().querySelectorAll('[data-garden], [data-height], [data-plot-side]')).toHaveLength(0);
    expect(el().querySelector('.plot--faded')).not.toBeNull();
    expect(el().querySelector('[aria-label^="Oak tree"]')).toBeNull();
  });

  it('selects a fence, then drags it as a whole', async () => {
    flatScreen();
    const fence = el().querySelector('[data-garden="fe1"]');
    pointer(fence, 'pointerdown', 0, -2000);
    expect(selected).toEqual([{ kind: 'garden', gardenKind: 'fences', id: 'fe1' }]);
    expect(gestures).toHaveLength(0);

    fixture.componentRef.setInput('selection', { kind: 'garden', gardenKind: 'fences', id: 'fe1' });
    await render();
    pointer(el().querySelector('[data-garden="fe1"]'), 'pointerdown', 0, -2000);
    pointer(null, 'pointermove', 1500, -1000);
    pointer(null, 'pointerup', 1500, -1000);
    expect(gestures).toEqual([
      { kind: 'garden', gardenKind: 'fences', id: 'fe1', dx: 1500, dy: 1000, phase: 'move' },
      { kind: 'garden', gardenKind: 'fences', id: 'fe1', dx: 1500, dy: 1000, phase: 'end' },
    ]);
  });

  it('drags a tree in the garden by the spot it was grabbed at', async () => {
    flatScreen();
    const tree = el().querySelector('[aria-label^="Oak tree in the garden"]');
    const item = house('flat').garden?.items[0];
    if (!item) throw new Error('no tree');
    const { x, y } = item.position;
    pointer(tree, 'pointerdown', x + 200, y - 100);
    pointer(null, 'pointermove', x + 700, y + 300);
    pointer(null, 'pointerup', x + 700, y + 300);
    expect(gestures.map((g) => g.phase)).toEqual(['move', 'end']);
    for (const g of gestures)
      expect(g).toMatchObject({ kind: 'item', itemId: item.id, centre: { x: x + 500, y: y + 400 } });
  });

  it('selects the plot by a side, drags a side outwards and a corner, and offers a corner on each side', async () => {
    flatScreen();
    // Side 1 runs east along y -5000 (the south side).
    pointer(el().querySelector('[data-plot-side="0"]'), 'pointerdown', 2000, -5000);
    expect(selected).toEqual([{ kind: 'plot' }]);
    fixture.componentRef.setInput('selection', { kind: 'plot' });
    await render();
    expect(el().querySelectorAll('[data-plot-add]')).toHaveLength(4);
    expect(el().querySelectorAll('.side-length')[0].textContent?.trim()).toBe('15.00 m');

    pointer(el().querySelector('[data-plot-side="0"]'), 'pointerdown', 2000, -5000);
    pointer(null, 'pointermove', 2000, -6000);
    pointer(null, 'pointerup', 2000, -6000);
    // South is outwards for the south side: +1000.
    expect(gestures.at(-1)).toEqual({ kind: 'plot-side', index: 0, byMm: 1000, phase: 'end' });

    pointer(el().querySelector('[data-plot-corner="2"]'), 'pointerdown', 10000, 12000);
    pointer(null, 'pointermove', 11000, 12500);
    pointer(null, 'pointerup', 11000, 12500);
    expect(gestures.at(-1)).toEqual({
      kind: 'plot-corner',
      index: 2,
      at: { x: 11000, y: 12500 },
      phase: 'end',
    });
  });

  it('drags a side outwards on a plot drawn clockwise too', async () => {
    const doc = house('flat');
    const plot = doc.layout.plot;
    if (!plot) throw new Error('no plot');
    // Clockwise: west side first, going north.
    const outline = [...plot.outline].reverse();
    fixture.componentRef.setInput('house', { ...doc, layout: { ...doc.layout, plot: { ...plot, outline } } });
    fixture.componentRef.setInput('selection', { kind: 'plot' });
    await render();
    flatScreen();
    const [a, b] = [outline[0], outline[1]];
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    // Outwards is away from the plot's middle (2500, 3500).
    const out = {
      x: Math.sign(midX - 2500) * (a.x === b.x ? 1 : 0),
      y: Math.sign(midY - 3500) * (a.y === b.y ? 1 : 0),
    };
    pointer(el().querySelector('[data-plot-side="0"]'), 'pointerdown', midX, midY);
    pointer(null, 'pointermove', midX + out.x * 2000, midY + out.y * 2000);
    pointer(null, 'pointerup', midX + out.x * 2000, midY + out.y * 2000);
    expect(gestures.at(-1)).toEqual({ kind: 'plot-side', index: 0, byMm: 2000, phase: 'end' });
  });

  it('turns clicks into snapped drawing points while a tool runs, over everything else', async () => {
    const points: { x: number; y: number }[] = [];
    fixture.componentInstance.drawPoint.subscribe((p) => points.push(p));
    fixture.componentRef.setInput('drawing', { mode: 'line', prompt: 'Fence' });
    fixture.componentRef.setInput('draft', [{ x: 0, y: 0 }]);
    await render();
    flatScreen();
    pointer(el().querySelector('[data-testid="draw-layer"]'), 'pointerdown', 4980, 210);
    expect(points).toEqual([{ x: 5000, y: 0 }]);
    // Nothing underneath was selected.
    expect(selected).toEqual([]);
  });
});

describe('HouseOutdoorInspector', () => {
  let fixture: ComponentFixture<HouseOutdoorInspector>;
  let changes: GardenShapeChange[];
  const el = () => fixture.nativeElement as HTMLElement;
  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    fixture = TestBed.createComponent(HouseOutdoorInspector);
    changes = [];
    fixture.componentInstance.changed.subscribe((c) => changes.push(c));
  });

  it('offers raising for decking only, and clears it when the material changes', async () => {
    fixture.componentRef.setInput('shape', { kind: 'surfaces', element: { ...DECK, raisedMm: 600 } });
    await render();
    expect(el().textContent).toContain('Raised');
    const material = el().querySelector('select') as HTMLSelectElement;
    material.value = 'lawn';
    material.dispatchEvent(new Event('change'));
    expect(changes[0].shape.element).toMatchObject({ material: 'lawn', raisedMm: 0 });
  });

  it('adds a gate in the middle of a fence with the next free id', async () => {
    const garden = { ...EMPTY_GARDEN, fences: [FENCE] };
    fixture.componentRef.setInput('shape', { kind: 'fences', element: FENCE });
    fixture.componentRef.setInput('garden', garden);
    await render();
    el().querySelector<HTMLButtonElement>('[data-testid="add-gate"]')?.click();
    expect((changes[0].shape.element as GardenFence).gates.at(-1)).toEqual({
      id: 'ga2',
      type: 'single',
      atMm: 5000,
      widthMm: 1000,
    });
  });

  it('keeps a deep end at least as deep as the pool, and shows the rim only on a slope', async () => {
    fixture.componentRef.setInput('shape', { kind: 'pools', element: POOL });
    await render();
    expect(el().textContent).not.toContain('Water level');
    fixture.componentRef.setInput('sloped', true);
    await render();
    expect(el().textContent).toContain('Water level');
    const deep = [...el().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][0];
    deep.checked = true;
    deep.dispatchEvent(new Event('change'));
    expect((changes[0].shape.element as GardenPool).deepEndMm).toBe(3000);
  });
});

describe('gardenDifferences', () => {
  const tree = (id: string, x: number) => ({
    id,
    catalogueItemId: 'c-tree',
    variant: null,
    position: { x, y: 9000, elevationMm: 0 },
    rotationDeg: 0,
    dimensionsMm: { w: 3000, d: 3000, h: 6000 },
    locked: false,
  });
  const names = new Map([['c-tree', { name: 'Oak tree' }]]) as never;

  it('says what was added, removed, moved or changed, one line per kind of thing', () => {
    const a = {
      ...EMPTY_GARDEN,
      fences: [FENCE],
      surfaces: [DECK],
      items: [tree('i1', 0), tree('i2', 4000), tree('i3', 8000)],
    };
    const b = {
      ...EMPTY_GARDEN,
      fences: [{ ...FENCE, points: FENCE.points.map((p) => ({ x: p.x + 500, y: p.y })) }],
      surfaces: [{ ...DECK, raisedMm: 600 }],
      pools: [POOL],
      items: [],
    };
    expect(gardenDifferences(a, b, names)).toEqual([
      { label: 'Decking', a: '1', b: 'Changed', differs: true },
      { label: 'Oak tree', a: '3', b: '3 removed', differs: true },
      { label: 'Picket fence', a: '1', b: 'Moved', differs: true },
      { label: 'Pool', a: 'None', b: 'Added', differs: true },
    ]);
    // The same garden: nothing.
    expect(gardenDifferences(a, a, names)).toEqual([]);
    // Several changes to one kind are listed together.
    const c = { ...a, items: [tree('i1', 500), tree('i4', 0)] };
    expect(gardenDifferences(a, c, names)).toEqual([
      { label: 'Oak tree', a: '3', b: '1 added, 2 removed, 1 moved', differs: true },
    ]);
  });

  it('starts the house comparison with the garden under Outside', () => {
    const doc = house('flat');
    const other = { ...doc, garden: { ...doc.garden, pools: [] } };
    const outside = houseDifferences(doc, other, names)[0];
    expect(outside.title).toBe('Outside');
    expect(outside.rows).toEqual([{ label: 'Pool', a: '1', b: 'Removed', differs: true }]);
  });
});
