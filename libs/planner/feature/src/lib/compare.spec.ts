import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { buildGeometry, emptyScene, setFloor, setLighting, setWallFinish } from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueItemResponse,
  DesignResponse,
  DesignSummary,
  RoomResponse,
  SceneDocument,
  SceneItem,
} from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesignCompare, type ComparePair } from './design-compare';
import { designDifferences } from './design-differences';
import { DesignPlanView } from './design-plan-view';
import { downloadImage } from './image-export';

// No WebGL in the test DOM: the compare page must fall back to the plans.
vi.mock('@spacecraft/planner/three', () => ({
  CompareView: class {
    constructor() {
      throw new Error('WebGL is not available');
    }
  },
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function catalogueItem(id: string, name: string): CatalogueItemResponse {
  return {
    id,
    name,
    category: 'living',
    widthMm: 2000,
    depthMm: 900,
    heightMm: 800,
    elevationMm: 0,
    minScale: 0.5,
    maxScale: 1.5,
    variants: [],
    licence: 'CC0-1.0',
    attribution: null,
    sourceUrl: null,
    modelUrl: null,
    modelBytes: null,
    thumbnailUrl: null,
    isActive: true,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    version: 'c1',
  };
}

const SOFA = catalogueItem('c-sofa', 'Sofa');
const CHAIR = catalogueItem('c-chair', 'Armchair');

function item(id: string, of: CatalogueItemResponse, x = 1000): SceneItem {
  return {
    id,
    catalogueItemId: of.id,
    variant: null,
    position: { x, y: 1000, elevationMm: 0 },
    rotationDeg: 0,
    dimensionsMm: { w: of.widthMm, d: of.depthMm, h: of.heightMm },
    locked: false,
  };
}

describe('designDifferences', () => {
  const names = new Map([
    [SOFA.id, SOFA],
    [CHAIR.id, CHAIR],
  ]);

  it('marks the lines that differ and summarises the furniture', () => {
    const a = { ...emptyScene(), items: [item('i1', SOFA)] };
    let b: SceneDocument = {
      ...emptyScene(),
      items: [item('i1', SOFA), item('i2', CHAIR), item('i3', CHAIR)],
    };
    b = setWallFinish(b, null, { kind: 'paint', colour: '#7a8f7b', sheen: 'satin' });
    b = setWallFinish(b, 'w2', { kind: 'paint', colour: '#C46F4E', sheen: 'gloss' });
    b = setFloor(b, 'walnut', 90);
    b = setLighting(b, 'evening');

    const rows = new Map(designDifferences(a, b, names).map((r) => [r.label, r]));

    expect(rows.get('Furniture')).toMatchObject({
      a: '1 item: sofa',
      b: '3 items: 2 × armchair, sofa',
      differs: true,
    });
    expect(rows.get('Layout')?.differs).toBe(false);
    expect(rows.get('Walls')).toMatchObject({ b: '#7A8F7B satin, 1 wall different', differs: true });
    expect(rows.get('Floor')).toMatchObject({ b: 'Dark walnut, turned 90°', differs: true });
    expect(rows.get('Ceiling')?.differs).toBe(false);
    expect(rows.get('Light')).toMatchObject({ a: 'Day', b: 'Evening', differs: true });
  });

  it('describes a photo finish as its paint when the room has no wall photos', () => {
    const a = emptyScene(); // the default: the wall's photo where there is one
    const b = setWallFinish(emptyScene(), null, { ...a.finishes.wallDefault, kind: 'paint' });
    const colour = a.finishes.wallDefault.colour.toUpperCase();

    const without = new Map(designDifferences(a, b, names).map((r) => [r.label, r]));
    expect(without.get('Walls')).toMatchObject({
      a: `${colour} matte`,
      b: `${colour} matte`,
      differs: false,
    });

    const withPhoto = new Map(designDifferences(a, b, names, new Set(['w1'])).map((r) => [r.label, r]));
    expect(withPhoto.get('Walls')).toMatchObject({
      a: `${colour} matte, photo on 1 wall`,
      b: `${colour} matte`,
      differs: true,
    });
  });

  it('tells moved furniture from different furniture', () => {
    const a = { ...emptyScene(), items: [item('i1', SOFA, 1000)] };
    const b = { ...emptyScene(), items: [item('x9', SOFA, 2500)] };

    const rows = new Map(designDifferences(a, b, names).map((r) => [r.label, r]));

    expect(rows.get('Furniture')?.differs).toBe(false);
    expect(rows.get('Layout')).toMatchObject({ a: 'Moved', differs: true });
    expect(designDifferences(a, a, names).some((r) => r.differs)).toBe(false);
  });
});

const geometry = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });

function design(id: string, name: string, scene: SceneDocument, roomId = 'r1'): DesignResponse {
  return {
    id,
    roomId,
    projectId: 'p1',
    name,
    isCurrentState: id === 'd1',
    scene,
    catalogue: [SOFA, CHAIR],
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    version: 'v1',
  };
}

function summary(d: DesignResponse): DesignSummary {
  return {
    id: d.id,
    roomId: d.roomId,
    name: d.name,
    isCurrentState: d.isCurrentState,
    itemCount: d.scene.items.length,
    duplicatedFromId: null,
    thumbnailUrl: null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    version: d.version,
  };
}

const room: RoomResponse = {
  id: 'r1',
  projectId: 'p1',
  name: 'Lounge',
  floorLevel: 0,
  sortOrder: 0,
  planRotationDeg: 0,
  ceilingHeightMm: geometry.ceilingHeightMm,
  geometry,
  templateId: null,
  coverThumbnailUrl: null,
  photoCount: 0,
  designCount: 3,
  currentDesignId: 'd1',
  createdAt: '2026-12-03T10:00:00Z',
  updatedAt: '2026-12-03T10:00:00Z',
  version: 'r1',
};

@Component({
  imports: [DesignCompare],
  template: `<sc-design-compare [a]="a()" [b]="b()" (picked)="picked.push($event)" />`,
})
class CompareHost {
  readonly a = signal('d1');
  readonly b = signal('d2');
  readonly picked: ComparePair[] = [];
}

describe('DesignCompare', () => {
  let fixture: ComponentFixture<CompareHost>;
  const designs = new Map<string, DesignResponse>();
  const el = () => fixture.nativeElement as HTMLElement;
  const api = {
    getDesign: vi.fn(async (id: string) => {
      const found = designs.get(id);
      if (!found) throw new ApiError(404, 'design_not_found', 'Not found', null, {});
      return found;
    }),
    getRoom: vi.fn(async () => room),
    listDesigns: vi.fn(async () => [...designs.values()].filter((d) => d.roomId === 'r1').map(summary)),
    listWallTextures: vi.fn(async () => []),
    mediaUrl: vi.fn((path: string | null) => path),
  };

  async function render(): Promise<void> {
    fixture = TestBed.createComponent(CompareHost);
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
  }

  beforeEach(() => {
    designs.clear();
    designs.set('d1', design('d1', 'Current state', { ...emptyScene(), items: [item('i1', SOFA)] }));
    designs.set(
      'd2',
      design('d2', 'Proposal A', setLighting({ ...emptyScene(), items: [item('i1', CHAIR)] }, 'evening')),
    );
    designs.set('d3', design('d3', 'Proposal B', emptyScene()));
    designs.set('other', design('other', 'Elsewhere', emptyScene(), 'r2'));
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: ProjectsApi, useValue: api }],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('falls back to the two plans without WebGL and lists what differs', async () => {
    await render();

    const plans = el().querySelectorAll('sc-design-plan-view');
    expect(plans.length).toBe(2);
    expect([...plans].map((p) => p.querySelector('svg')?.getAttribute('aria-label'))).toEqual([
      'Plan of Current state',
      'Plan of Proposal A',
    ]);
    // Read-only: no furniture buttons to select or drag.
    expect(el().querySelector('sc-design-plan-view [role=button]')).toBeNull();
    const radio3d = [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')].find((b) =>
      b.textContent?.includes('3D'),
    );
    expect(radio3d?.disabled).toBe(true);

    const differing = [...el().querySelectorAll('tr.differs th')].map((th) => th.textContent?.trim());
    expect(differing).toEqual(['Furniture (different)', 'Light (different)']);
  });

  it('shows one design at a time and flips between them', async () => {
    await render();
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find((b) => b.textContent?.includes('One at a time'))
      ?.click();
    await fixture.whenStable();

    expect(el().querySelectorAll('sc-design-plan-view').length).toBe(1);
    const flip = [...el().querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Show Proposal A'),
    );
    flip?.click();
    await fixture.whenStable();
    expect(el().querySelector('sc-design-plan-view svg')?.getAttribute('aria-label')).toBe(
      'Plan of Proposal A',
    );
  });

  it('asks the host to move to another pair when a design is picked or the pair swapped', async () => {
    await render();
    const second = el().querySelectorAll<HTMLSelectElement>('select')[1];
    expect([...second.options].map((o) => o.textContent?.trim())).toEqual([
      'Current state',
      'Proposal A',
      'Proposal B',
    ]);
    second.value = 'd3';
    second.dispatchEvent(new Event('change'));
    (el().querySelector('[aria-label="Swap the designs"]') as HTMLButtonElement).click();

    expect(fixture.componentInstance.picked).toEqual([
      { a: 'd1', b: 'd3' },
      { a: 'd2', b: 'd1' },
    ]);
  });

  it('refuses designs from different rooms and says when one is missing', async () => {
    fixture = TestBed.createComponent(CompareHost);
    fixture.componentInstance.b.set('other');
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    expect(el().textContent).toContain('different rooms');

    fixture.componentInstance.b.set('gone');
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    expect(el().textContent).toContain('no longer exists');
  });

  it('exports both plans as one image named after the pair', async () => {
    await render();
    const image = new Blob(['png'], { type: 'image/png' });
    const plan = vi.spyOn(DesignPlanView.prototype, 'exportImage').mockResolvedValue(image);
    const save = vi.spyOn(downloadImage, 'save').mockResolvedValue('saved');
    // The test DOM cannot decode images: show one design so no joining is needed.
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find((b) => b.textContent?.includes('One at a time'))
      ?.click();
    await fixture.whenStable();

    [...el().querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Export image'))
      ?.click();
    await settle();

    expect(plan).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(image, 'lounge-current-state-plan.png');
  });
});
