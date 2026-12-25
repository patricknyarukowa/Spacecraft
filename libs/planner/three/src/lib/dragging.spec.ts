// @vitest-environment jsdom
import {
  buildGeometry,
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  emptyScene,
  GARDEN,
  type HouseGarden,
  type HouseLayout,
  type Point,
} from '@spacecraft/planner/engine';
import type { SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { InstancedMesh, type Object3D, type PerspectiveCamera, Vector3, type WebGLRenderer } from 'three';
import type { AssetCache } from './assets';
import { FURNITURE_PART, FurnitureLayer } from './furniture';
import type { HouseStage } from './house-stage';
import { HouseView, type HouseSelection } from './house-view';
import { PlannerView } from './planner-view';
import { MM } from './room-builder';

/**
 * Dragging furniture in the 3D views with real pointer events: the grabbed spot stays under the pointer, the drag
 * starts with it and ends when it is let go, wherever that is, and a step only touches what moved.
 */

const WIDTH = 1000;
const HEIGHT = 700;
const draws: number[] = [];

vi.mock('./lighting', () => ({
  LightingRig: class {
    current = 'day';
    setMode(mode: string) {
      this.current = mode;
    }
    fit() {
      // Not needed here.
    }
    dispose() {
      // Not needed here.
    }
  },
}));

// No WebGL here: a renderer that only counts what it is asked to draw.
vi.mock('./view-helpers', async (original) => ({
  ...(await original<typeof import('./view-helpers')>()),
  createRenderer: () => {
    const canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, WIDTH, HEIGHT);
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    return {
      domElement: canvas,
      capabilities: { getMaxAnisotropy: () => 1 },
      setSize: () => undefined,
      render: (scene: Object3D, camera: PerspectiveCamera) => {
        scene.updateMatrixWorld();
        camera.updateMatrixWorld();
        draws.push(1);
      },
      dispose: () => undefined,
      forceContextLoss: () => undefined,
    } as unknown as WebGLRenderer;
  },
}));
vi.mock('./assets', async (original) => ({
  ...(await original<typeof import('./assets')>()),
  AssetCache: class {
    model = () => new Promise(() => undefined);
    texture = () => new Promise(() => undefined);
    floor = () => new Promise(() => undefined);
    textureSet = () => new Promise(() => undefined);
    isOwned = () => false;
    dispose = () => undefined;
  },
}));

const geometry = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);
const box = (id: string, x: number, y: number, h = 1900): SceneItem => ({
  id,
  catalogueItemId: 'c1',
  variant: null,
  position: { x, y, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w: 600, d: 600, h },
  locked: false,
});
const sceneOf = (...items: SceneItem[]): SceneDocument => ({ ...emptyScene(), items });
const lookup = () => undefined;

let frames: FrameRequestCallback[];
function runFrame(): void {
  const due = frames;
  frames = [];
  due.forEach((f) => f(0));
}

beforeEach(() => {
  frames = [];
  draws.length = 0;
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      disconnect = () => undefined;
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function container(): HTMLElement {
  const el = document.createElement('div');
  Object.defineProperties(el, { clientWidth: { value: WIDTH }, clientHeight: { value: HEIGHT } });
  return el;
}

function send(canvas: HTMLElement, type: string, at: Point, more: PointerEventInit = {}): void {
  canvas.dispatchEvent(
    new PointerEvent(type, {
      clientX: at.x,
      clientY: at.y,
      pointerId: 1,
      pointerType: 'mouse',
      buttons: type === 'pointerup' ? 0 : 1,
      bubbles: true,
      ...more,
    }),
  );
}

/** A scene point in CSS pixels. */
function onScreen(view: { canvas: HTMLElement }, p: Vector3): Point {
  const camera = (view as unknown as { camera: PerspectiveCamera }).camera;
  camera.updateMatrixWorld();
  const v = p.clone().project(camera);
  return { x: ((v.x + 1) / 2) * WIDTH, y: ((1 - v.y) / 2) * HEIGHT };
}

interface Step {
  readonly id: string;
  readonly centre: Point;
  readonly phase: string;
}

async function roomView(item: SceneItem) {
  const steps: Step[] = [];
  let scene = sceneOf(item);
  const view = new PlannerView(container(), {
    events: {
      select: () => undefined,
      rotate: () => undefined,
      drag: (id, centre, phase) => {
        steps.push({ id, centre, phase });
        scene = sceneOf({ ...item, position: { ...item.position, ...centre } });
        view.setDesign(scene, lookup, null);
      },
    },
  });
  await view.setRoom(geometry);
  view.setDesign(scene, lookup, null);
  runFrame();
  return { view, steps };
}

const flatLayout: HouseLayout = {
  schemaVersion: 1,
  floors: [{ level: 0, name: 'Ground floor', heightMm: 2800 }],
  stairs: [],
  roofs: [],
};

async function houseView(
  scene: SceneDocument,
  outdoors: { layout: HouseLayout; garden: HouseGarden } | null = null,
  selected: { roomId: string; itemId: string } | null = null,
) {
  const steps: (Step & { roomId: string })[] = [];
  const picked: (HouseSelection | null)[] = [];
  const view = new HouseView(container(), {
    events: {
      select: (s) => picked.push(s),
      rotate: () => undefined,
      drag: (roomId, id, centre, phase) => steps.push({ roomId, id, centre, phase }),
    },
  });
  await view.setHouse({
    rooms: [{ id: 'a', name: 'a', floorLevel: 0, x: 0, y: 0, rotationDeg: 0, geometry }],
    layout: outdoors?.layout ?? flatLayout,
    finishes: DEFAULT_HOUSE_FINISHES,
  });
  view.setGarden(outdoors?.garden ?? null);
  view.setScenes(new Map([['a', scene]]), lookup, selected);
  runFrame();
  return { view, steps, picked, stage: (view as unknown as { stage: HouseStage }).stage };
}

describe('dragging furniture in 3D', () => {
  it('keeps the spot that was grabbed under the pointer, however tall the item (room planner)', async () => {
    const { view, steps } = await roomView(box('i1', 2000, 1500));
    const grabbed = new Vector3(2, 1.9, -1.5); // The middle of its top.
    const from = onScreen(view, grabbed);
    send(view.canvas, 'pointerdown', from);
    for (const [dx, dy] of [
      [10, 0],
      [60, 25],
      [-80, 40],
    ]) {
      const to = { x: from.x + dx, y: from.y + dy };
      send(view.canvas, 'pointermove', to);
      const { centre } = steps[steps.length - 1];
      const now = onScreen(view, new Vector3(centre.x * MM, 1.9, -centre.y * MM));
      expect(now.x).toBeCloseTo(to.x, 1);
      expect(now.y).toBeCloseTo(to.y, 1);
    }
  });

  it('keeps it there in the house editor too, indoors and up a slope outdoors', async () => {
    const { view, steps } = await houseView(sceneOf(box('i1', 2000, 1500)));
    const from = onScreen(view, new Vector3(2, 1.9, -1.5));
    send(view.canvas, 'pointerdown', from);
    send(view.canvas, 'pointermove', { x: from.x + 50, y: from.y - 20 });
    const { centre } = steps[0];
    const now = onScreen(view, new Vector3(centre.x * MM, 1.9, -centre.y * MM));
    expect(now.x).toBeCloseTo(from.x + 50, 1);
    expect(now.y).toBeCloseTo(from.y - 20, 1);

    // Ground rising to the east, clear of the house.
    const plot = {
      outline: [
        { x: -5000, y: -15000 },
        { x: 15000, y: -15000 },
        { x: 15000, y: 12000 },
        { x: -5000, y: 12000 },
      ],
      ground: {
        mode: 'sloped' as const,
        cover: 'grass' as const,
        areas: [],
        points: [
          { id: 'h1', x: -5000, y: 9000, heightMm: 0 },
          { id: 'h2', x: 15000, y: 9000, heightMm: 3000 },
        ],
      },
    };
    const garden: HouseGarden = { ...EMPTY_GARDEN, items: [box('g1', 2000, 8000, 1000)] };
    const out = await houseView(sceneOf(), { layout: { ...flatLayout, schemaVersion: 2, plot }, garden });
    const top = (p: Point) => new Vector3(p.x * MM, (out.stage.groundHeight(p) + 1000) * MM, -p.y * MM);
    const start = onScreen(out.view, top({ x: 2000, y: 8000 }));
    send(out.view.canvas, 'pointerdown', start);
    const to = { x: start.x + 90, y: start.y + 5 };
    send(out.view.canvas, 'pointermove', to);
    expect(out.steps[0]).toMatchObject({ roomId: GARDEN, id: 'g1', phase: 'move' });
    const there = onScreen(out.view, top(out.steps[0].centre));
    expect(Math.hypot(there.x - to.x, there.y - to.y)).toBeLessThan(1);
    // The ground did rise under it.
    expect(
      out.stage.groundHeight(out.steps[0].centre) - out.stage.groundHeight({ x: 2000, y: 8000 }),
    ).not.toBeCloseTo(0, 0);
  });

  it('starts within 4 pixels of a mouse, but lets a finger settle', async () => {
    const { view, steps } = await roomView(box('i1', 2000, 1500));
    const from = onScreen(view, new Vector3(2, 1.9, -1.5));
    send(view.canvas, 'pointerdown', from);
    send(view.canvas, 'pointermove', { x: from.x + 2, y: from.y });
    expect(steps).toHaveLength(0);
    send(view.canvas, 'pointermove', { x: from.x + 4, y: from.y });
    expect(steps).toHaveLength(1);
    send(view.canvas, 'pointerup', { x: from.x + 4, y: from.y });

    const touch = await roomView(box('i1', 2000, 1500));
    send(touch.view.canvas, 'pointerdown', from, { pointerType: 'touch' });
    send(touch.view.canvas, 'pointermove', { x: from.x + 5, y: from.y }, { pointerType: 'touch' });
    expect(touch.steps).toHaveLength(0);
    send(touch.view.canvas, 'pointermove', { x: from.x + 7, y: from.y }, { pointerType: 'touch' });
    expect(touch.steps).toHaveLength(1);
  });

  it('holds the pointer, and ends once when it is let go, cancelled or found with no button down', async () => {
    for (const how of ['pointerup', 'pointercancel', 'lost'] as const) {
      for (const make of [
        () => roomView(box('i1', 2000, 1500)),
        () => houseView(sceneOf(box('i1', 2000, 1500))),
      ]) {
        const { view, steps } = await make();
        const from = onScreen(view, new Vector3(2, 1.9, -1.5));
        send(view.canvas, 'pointerdown', from);
        expect(view.canvas.setPointerCapture).toHaveBeenCalledWith(1);
        send(view.canvas, 'pointermove', { x: from.x + 40, y: from.y });
        if (how === 'lost') send(view.canvas, 'pointermove', { x: from.x + 90, y: from.y }, { buttons: 0 });
        else send(view.canvas, how, { x: from.x + 40, y: from.y });
        // Moving on afterwards does nothing.
        send(view.canvas, 'pointermove', { x: from.x + 120, y: from.y }, { buttons: 0 });
        expect(steps.map((s) => s.phase)).toEqual(['move', 'end']);
        expect(steps[1].centre.x).toBeCloseTo(steps[0].centre.x, 3);
        expect(steps[1].centre.y).toBeCloseTo(steps[0].centre.y, 3);
        view.dispose();
      }
    }
  });

  it('asks for the frame as it handles the move, so the item is drawn with the pointer and not a frame behind', async () => {
    const { view } = await houseView(sceneOf(box('i1', 2000, 1500)));
    const from = onScreen(view, new Vector3(2, 1.9, -1.5));
    runFrame();
    draws.length = 0;
    send(view.canvas, 'pointerdown', from);
    // The editor's own update, queued by the edit, comes first in the frame; this one draws what it changed.
    send(view.canvas, 'pointermove', { x: from.x + 40, y: from.y });
    expect(frames).toHaveLength(1);
    runFrame();
    expect(draws).toHaveLength(1);
  });

  it('takes a press beside a selected item for what is there, not for the outline', async () => {
    const { view, picked, stage } = await houseView(sceneOf(box('i1', 1000, 1500, 800)), null, {
      roomId: 'a',
      itemId: 'i1',
    });
    expect(stage.scene.getObjectByName('outline')).toBeDefined();
    // Floor, 400 mm clear of the item and of the ring that turns it.
    const floor = onScreen(view, new Vector3(2.3, 0, -1.5));
    send(view.canvas, 'pointerdown', floor);
    send(view.canvas, 'pointerup', floor);
    expect(picked).toEqual([{ kind: 'room', roomId: 'a' }]);
  });
});

describe('what a drag step redraws', () => {
  it('leaves a layer alone when nothing in it changed, and moves only the item that did', () => {
    const lookups = vi.fn(() => undefined);
    const layer = new FurnitureLayer({} as AssetCache, () => undefined);
    const items = [box('i1', 500, 500), box('i2', 2000, 500)];
    layer.sync(items, lookups, null, new Set());
    lookups.mockClear();
    layer.sync(items, lookups, null, new Set());
    expect(lookups).not.toHaveBeenCalled();

    layer.group.updateMatrixWorld();
    const still = layer.group.getObjectByName(FURNITURE_PART.item('i2'));
    const update = vi.spyOn(still as NonNullable<typeof still>, 'updateMatrix');
    layer.sync(
      [{ ...items[0], position: { x: 900, y: 700, elevationMm: 0 } }, items[1]],
      lookups,
      null,
      new Set(),
    );
    layer.group.updateMatrixWorld();
    expect(update).not.toHaveBeenCalled();
    const moved = layer.group.getObjectByName(FURNITURE_PART.item('i1'));
    const at = new Vector3().setFromMatrixPosition(
      (moved as NonNullable<typeof moved>).children[0].matrixWorld,
    );
    expect(at.x).toBeCloseTo(0.9);
    expect(at.z).toBeCloseTo(-0.7);
  });

  it('keeps the garden: its lawns, paths and instanced plants are not rebuilt as an item moves', async () => {
    const plot = {
      outline: [
        { x: -5000, y: -15000 },
        { x: 15000, y: -15000 },
        { x: 15000, y: 8000 },
        { x: -5000, y: 8000 },
      ],
      ground: { mode: 'flat' as const, cover: 'grass' as const, areas: [], points: [] },
    };
    const garden: HouseGarden = {
      ...EMPTY_GARDEN,
      paths: [
        {
          id: 'pa1',
          material: 'gravel',
          points: [
            { x: 0, y: -5000 },
            { x: 5000, y: -5000 },
          ],
          widthMm: 900,
        },
      ],
      items: [box('g1', 4000, -9000), box('g2', 6000, -9000)],
    };
    const { view, stage } = await houseView(sceneOf(), {
      layout: { ...flatLayout, schemaVersion: 2, plot },
      garden,
    });
    const elements = () => {
      const path =
        stage.scene.getObjectByName('garden-path:pa1') ?? stage.scene.getObjectByName('garden-elements');
      expect(path).toBeDefined();
      return path;
    };
    const before = elements();
    const walk = stage.walk;
    const [a, b] = garden.items;
    view.setGarden({ ...garden, items: [{ ...a, position: { ...a.position, x: 5000 } }, b] });
    expect(elements()).toBe(before);
    expect(stage.walk).toBe(walk);
    expect(stage.scene.getObjectByName(FURNITURE_PART.item('g1'))?.position.x).toBeCloseTo(5);
    // A changed path is.
    view.setGarden({ ...garden, paths: [{ ...garden.paths[0], widthMm: 1200 }] });
    expect(elements()).not.toBe(before);
    expect(stage.walk).not.toBe(walk);
    expect(
      stage.scene.getObjectsByProperty('isInstancedMesh', true).every((o) => o instanceof InstancedMesh),
    ).toBe(true);
  });
});
