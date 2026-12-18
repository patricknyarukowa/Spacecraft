import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  buildGeometry,
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  emptyScene,
  type HouseDocument,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import type {
  CatalogueItemResponse,
  HouseResponse,
  HouseRoomResponse,
  HouseVersionResponse,
  HouseVersionSummary,
  SceneDocument,
} from '@spacecraft/shared/models';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HouseCompare } from './house-compare';
import { houseDifferences } from './house-differences';

/** Stand-in 3D views: they record where their camera was put, and report a move when told to. */
const views: FakeView[] = [];
class FakeView {
  readonly poses: unknown[] = [];
  constructor(
    _el: HTMLElement,
    readonly options: { events: { camera?: (pose: unknown) => void } },
  ) {
    views.push(this);
  }
  setHouse = vi.fn(async () => undefined);
  setScenes = vi.fn();
  setGarden = vi.fn();
  setViewState = vi.fn();
  setSelection = vi.fn();
  setCameraMode = vi.fn();
  setCameraPose(pose: unknown): void {
    this.poses.push(pose);
  }
  exportImage = vi.fn(async () => new Blob(['png'], { type: 'image/png' }));
  dispose = vi.fn();
}
vi.mock('@spacecraft/planner/three', () => ({ HouseView: FakeView }));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const SOFA = {
  id: 'c-sofa',
  name: 'Sofa',
  category: 'living',
  widthMm: 2000,
  depthMm: 900,
  heightMm: 800,
  variants: [],
} as unknown as CatalogueItemResponse;

function room(id: string, name: string, level: number, x: number): HouseRoomResponse {
  return {
    id,
    name,
    floorLevel: level,
    planXMm: x,
    planYMm: 0,
    planRotationDeg: 0,
    placed: true,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }),
    floorPlanId: null,
    version: `${id}-v1`,
  } as HouseRoomResponse;
}

function withSofa(): SceneDocument {
  const scene = emptyScene();
  return {
    ...scene,
    items: [
      {
        id: 'i1',
        catalogueItemId: 'c-sofa',
        variant: null,
        position: { x: 2000, y: 1500, elevationMm: 0 },
        rotationDeg: 0,
        dimensionsMm: { w: 2000, d: 900, h: 800 },
        locked: false,
      },
    ],
  };
}

const HOUSE = {
  projectId: 'p1',
  projectName: 'Home',
  layout: {
    schemaVersion: 1,
    floors: [
      { level: 0, name: 'Ground floor', heightMm: 2800 },
      { level: 1, name: 'First floor', heightMm: 2800 },
    ],
    stairs: [],
    roofs: [],
  },
  layoutVersion: 'l1',
  rooms: [room('a', 'Lounge', 0, 0), room('b', 'Kitchen', 0, 4100), room('c', 'Bedroom', 1, 0)],
  versions: [
    { id: 'v1', name: 'Current state', isCurrentState: true },
    { id: 'v2', name: 'Proposal A', isCurrentState: false },
  ] as HouseVersionSummary[],
} as HouseResponse;

function version(id: string, name: string, change: boolean): HouseVersionResponse {
  return {
    id,
    projectId: 'p1',
    name,
    isCurrentState: id === 'v1',
    finishes: change
      ? { ...DEFAULT_HOUSE_FINISHES, outsideWalls: { colour: '#7A8F7B' } }
      : DEFAULT_HOUSE_FINISHES,
    garden: EMPTY_GARDEN,
    rooms: [
      { roomId: 'a', designId: `da-${id}`, scene: change ? withSofa() : emptyScene(), version: 'x' },
      { roomId: 'b', designId: `db-${id}`, scene: emptyScene(), version: 'x' },
      { roomId: 'c', designId: `dc-${id}`, scene: emptyScene(), version: 'x' },
    ],
    catalogue: change ? [SOFA] : [],
    version: `${id}-f1`,
  } as unknown as HouseVersionResponse;
}

describe('houseDifferences', () => {
  it('groups what differs by room, outside first, naming floors when there are several', () => {
    const doc = (v: HouseVersionResponse): HouseDocument => ({
      layout: HOUSE.layout as HouseDocument['layout'],
      rooms: HOUSE.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        floorLevel: r.floorLevel,
        x: r.planXMm,
        y: 0,
        rotationDeg: 0,
        geometry: r.geometry,
      })),
      scenes: Object.fromEntries(v.rooms.map((p) => [p.roomId, p.scene])),
      finishes: v.finishes as HouseDocument['finishes'],
      garden: EMPTY_GARDEN,
    });
    const groups = houseDifferences(
      doc(version('v1', 'Current state', false)),
      doc(version('v2', 'Proposal A', true)),
      new Map([[SOFA.id, SOFA]]),
    );
    expect(groups.map((g) => g.title)).toEqual([
      'Outside',
      'Kitchen (Ground floor)',
      'Lounge (Ground floor)',
      'Bedroom (First floor)',
    ]);
    expect(groups[0].rows).toEqual([expect.objectContaining({ label: 'Outside walls', b: '#7A8F7B' })]);
    expect(groups[2].rows.length).toBeGreaterThan(0);
    expect(groups[2].rows).toContainEqual(expect.objectContaining({ a: 'None', b: '1 item: sofa' }));
    // Unchanged rooms have no lines.
    expect(groups[1].rows).toEqual([]);
    expect(groups[3].rows).toEqual([]);
  });
});

describe('HouseCompare', () => {
  let fixture: ComponentFixture<HouseCompare>;
  let api: { getHouse: ReturnType<typeof vi.fn>; getHouseVersion: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    views.length = 0;
    api = {
      getHouse: vi.fn(async () => HOUSE),
      getHouseVersion: vi.fn(async (id: string) =>
        version(id, id === 'v1' ? 'Current state' : 'Proposal A', id === 'v2'),
      ),
    };
    TestBed.configureTestingModule({
      imports: [HouseCompare],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: ProjectsApi,
          useValue: { ...api, listWallTextures: vi.fn(async () => []), mediaUrl: (p: string) => p },
        },
      ],
    });
    fixture = TestBed.createComponent(HouseCompare);
    fixture.componentRef.setInput('projectId', 'p1');
    fixture.componentRef.setInput('a', 'v1');
    fixture.componentRef.setInput('b', 'v2');
    await settle();
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
  });

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;

  it('shows both versions in 3D with their cameras in step', () => {
    expect(views).toHaveLength(2);
    const pose = { position: [1, 2, 3], target: [0, 0, 0] };
    views[0].options.events.camera?.(pose);
    expect(views[1].poses).toEqual([pose]);
    expect(views[0].poses).toEqual([]);
    // And the other way round.
    views[1].options.events.camera?.({ position: [4, 5, 6], target: [0, 0, 0] });
    expect(views[0].poses).toEqual([{ position: [4, 5, 6], target: [0, 0, 0] }]);
  });

  it('keeps both views on the floor picked, and lists differences by room', async () => {
    const floor = el().querySelector<HTMLSelectElement>('[data-testid="compare-floor"]');
    if (!floor) throw new Error('no floor picker');
    floor.value = '1';
    floor.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    for (const view of views)
      expect(view.setViewState).toHaveBeenLastCalledWith(expect.objectContaining({ level: 1 }));

    const titles = [...el().querySelectorAll('.group__title')].map((h) => h.textContent?.trim());
    expect(titles[0]).toBe('Outside');
    expect(el().textContent).toContain('The same in both.');
    expect(el().textContent).toContain('#7A8F7B');
  });

  it('shows plans of the same floor, one at a time with the toggle', async () => {
    const button = (text: string) =>
      [...el().querySelectorAll('button')].find((b) =>
        b.textContent?.trim().startsWith(text),
      ) as HTMLButtonElement;
    button('Plan').click();
    await fixture.whenStable();
    expect(el().querySelectorAll('sc-house-plan-view')).toHaveLength(2);
    button('One at a time').click();
    await fixture.whenStable();
    const plans = () =>
      [...el().querySelectorAll('sc-house-plan-view svg')].map((s) => s.getAttribute('aria-label'));
    expect(plans()).toEqual(['Plan of Ground floor in Current state']);
    button('Show Proposal A').click();
    await fixture.whenStable();
    expect(plans()).toEqual(['Plan of Ground floor in Proposal A']);
  });

  it('refuses versions of another house', async () => {
    api.getHouseVersion.mockImplementation(async (id: string) => ({
      ...version(id, id, false),
      projectId: 'other',
    }));
    fixture.componentRef.setInput('b', 'v3');
    await settle();
    await fixture.whenStable();
    expect(el().textContent).toContain('These versions belong to different houses');
  });
});
