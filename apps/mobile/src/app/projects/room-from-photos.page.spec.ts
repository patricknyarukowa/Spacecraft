import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AlertController, provideIonicAngular } from '@ionic/angular';
import { ReconstructionApi, rememberTutorialSeen } from '@spacecraft/projects/reconstruction';
import { PHOTO_NOTICE_VERSION, ProjectsApi } from '@spacecraft/projects/state';
import { AccountService, ApiError, AuthService } from '@spacecraft/shared/data-access';
import type { PhotoResponse, ReconstructionResponse, RoomResponse } from '@spacecraft/shared/models';
import { of } from 'rxjs';
import { PhotoCapture } from './photo-capture';
import { buildGeometry } from '@spacecraft/planner/engine';
import { RoomFromPhotosPage, nextWall } from './room-from-photos.page';

const geometry = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);

const room: RoomResponse = {
  id: 'r1',
  projectId: 'p1',
  name: 'Bedroom',
  floorLevel: 0,
  sortOrder: 0,
  planRotationDeg: 0,
  ceilingHeightMm: 2500,
  geometry,
  templateId: null,
  photoCount: 1,
  designCount: 1,
  currentDesignId: 'd1',
  coverThumbnailUrl: null,
  createdAt: '2026-12-10T10:00:00Z',
  updatedAt: '2026-12-10T10:00:00Z',
  version: 'r',
};

const photo = (id: string): PhotoResponse => ({
  id,
  roomId: 'r1',
  originalFileName: `${id}.jpg`,
  contentType: 'image/webp',
  sizeBytes: 100,
  width: 4,
  height: 3,
  wallTag: null,
  uploadedAt: '2026-12-10T10:00:00Z',
  url: `/media/${id}?sig=1`,
  thumbnailUrl: `/media/${id}-t?sig=1`,
  urlsExpireAt: '2026-12-10T10:05:00Z',
});

const job = (overrides: Partial<ReconstructionResponse> = {}): ReconstructionResponse =>
  ({
    id: 'j1',
    roomId: 'r1',
    status: 'needsAttention',
    step: 'checking',
    progressDone: 1,
    progressTotal: 1,
    input: {
      schemaVersion: 1,
      shapeKind: 'rectangle',
      geometry,
      photos: [{ photoId: 'p1', wallId: 'w1' }],
      roomVersion: 'r',
    },
    check: {
      schemaVersion: 1,
      verdict: 'warnings',
      photos: [],
      advice: [{ code: 'photo_blurry', blocking: false, photoId: 'p1', wallId: 'w1' }],
    },
    proposal: null,
    catalogue: [],
    errorCode: null,
    canBuild: true,
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    expiresAt: '2026-12-17T10:00:00Z',
    ...overrides,
  }) as ReconstructionResponse;

// Protected members are reached through an untyped handle in tests only.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handle = any;

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  fixture.detectChanges();
  await fixture.whenStable();
};

function create(
  options: {
    photos?: PhotoResponse[];
    jobs?: ReconstructionResponse[];
    confirm?: 'destructive' | 'cancel';
    projectType?: 'house' | 'room';
  } = {},
) {
  const deletePhoto = vi.fn().mockResolvedValue(undefined);
  const alerts = {
    create: vi.fn().mockResolvedValue({
      present: vi.fn().mockResolvedValue(undefined),
      onDidDismiss: vi.fn().mockResolvedValue({ role: options.confirm ?? 'cancel' }),
    }),
  };
  let uploaded = 0;
  const takePhoto = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(new File(['x'], `shot-${++uploaded}.jpg`, { type: 'image/jpeg' })),
    );
  const uploadPhoto = vi
    .fn()
    .mockImplementation((_room: string, file: File) =>
      of({ kind: 'done', photo: photo(file.name.replace('.jpg', '')) }),
    );
  const reconstructions = {
    capabilities: vi.fn().mockResolvedValue({ enabled: true, maxPhotos: 30 }),
    list: vi.fn().mockResolvedValue((options.jobs ?? []).map((j) => ({ id: j.id, status: j.status }))),
    get: vi.fn().mockImplementation((id: string) => Promise.resolve(options.jobs?.find((j) => j.id === id))),
    start: vi.fn().mockImplementation(() => Promise.resolve(job({ id: 'j2' }))),
    accept: vi
      .fn()
      .mockRejectedValue(
        new ApiError(409, 'design_not_empty', 'Conflict', 'The current state already has furniture.', {}),
      ),
  };
  TestBed.configureTestingModule({
    providers: [
      provideIonicAngular({ mode: 'md' }),
      provideRouter([{ path: '**', children: [] }]),
      {
        provide: ProjectsApi,
        useValue: {
          mediaUrl: (p: string | null) => p,
          getRoom: vi.fn().mockResolvedValue(room),
          listPhotos: vi.fn().mockResolvedValue(options.photos ?? []),
          getProject: vi
            .fn()
            .mockResolvedValue({ id: 'p1', name: 'House', type: options.projectType ?? 'house' }),
          uploadPhoto,
          deletePhoto,
        },
      },
      { provide: AlertController, useValue: alerts },
      { provide: ReconstructionApi, useValue: reconstructions },
      {
        provide: AuthService,
        useValue: { user: signal({ displayName: 'Ada', photoConsentVersion: PHOTO_NOTICE_VERSION }) },
      },
      { provide: AccountService, useValue: { recordPhotoConsent: vi.fn().mockResolvedValue({}) } },
      {
        provide: PhotoCapture,
        useValue: { native: true, takePhoto, chooseFromGallery: vi.fn().mockResolvedValue([]) },
      },
    ],
  });
  vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(RoomFromPhotosPage);
  fixture.componentRef.setInput('id', 'r1');
  return {
    fixture,
    c: fixture.componentInstance as Handle,
    uploadPhoto,
    takePhoto,
    reconstructions,
    deletePhoto,
    alerts,
  };
}

describe('mobile rooms from photos', () => {
  beforeEach(() => rememberTutorialSeen(true));
  afterEach(() => rememberTutorialSeen(false));

  it('turns right to the wall before, skipping walls already photographed', () => {
    const walls = ['w1', 'w2', 'w3', 'w4'];
    expect(nextWall(walls, 'w1', new Set(['w1']))).toBe('w4');
    expect(nextWall(walls, 'w4', new Set(['w1', 'w4', 'w3']))).toBe('w2');
    expect(nextWall(walls, 'w2', new Set(walls))).toBeNull();
    expect(nextWall(walls, 'w9', new Set(['w1']))).toBe('w2');
  });

  it('guides the camera round the room, then asks for the check with each photo on its wall', async () => {
    const { fixture, c, uploadPhoto, reconstructions } = create();
    await settle(fixture);
    expect(c.editor.rows().map((r: { lengthMm: number }) => r.lengthMm)).toEqual([4000, 3000, 4000, 3000]);

    c.stage.set('capture');
    c.facing.set('w1');
    await c.shoot('w1');
    expect(c.facing()).toBe('w4');
    await c.shoot('w4');
    c.skip('w3');
    expect(c.facing()).toBe('w2');
    await c.shoot('w2');
    expect(c.facing()).toBeNull();
    await settle(fixture);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Every wall done');

    await c.start();
    expect(uploadPhoto).toHaveBeenCalledTimes(3);
    expect(reconstructions.start).toHaveBeenCalledWith('r1', {
      shape: {
        kind: 'walls',
        lengthMm: null,
        widthMm: null,
        walls: [
          { heading: 0, lengthMm: 4000 },
          { heading: 1, lengthMm: 3000 },
          { heading: 2, lengthMm: 4000 },
          { heading: 3, lengthMm: 3000 },
        ],
      },
      ceilingHeightMm: 2500,
      photos: [
        { photoId: 'shot-1', wallId: 'w1' },
        { photoId: 'shot-2', wallId: 'w4' },
        { photoId: 'shot-3', wallId: 'w2' },
      ],
    });
  });

  it('deletes a photo taken by mistake after asking, and asks for that wall again', async () => {
    const { fixture, c, deletePhoto, alerts, reconstructions } = create({ confirm: 'destructive' });
    await settle(fixture);
    c.stage.set('capture');
    c.facing.set('w1');
    for (const wall of ['w1', 'w4', 'w3', 'w2']) await c.shoot(wall);
    expect(c.facing()).toBeNull();
    await settle(fixture);

    const w4 = c.allShots().find((s: { wallId: string }) => s.wallId === 'w4');
    await c.remove(w4);
    await settle(fixture);
    expect(alerts.create).toHaveBeenCalledWith(expect.objectContaining({ header: 'Delete this photo?' }));
    expect(deletePhoto).toHaveBeenCalledWith('shot-2');
    expect(c.allShots().map((s: { wallId: string }) => s.wallId)).toEqual(['w1', 'w3', 'w2']);
    // The wall waits for a photo again: take one, or skip it.
    expect(c.facing()).toBe('w4');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Skip this wall');

    c.skip('w4');
    await c.start();
    expect(reconstructions.start).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({
        photos: [
          { photoId: 'shot-1', wallId: 'w1' },
          { photoId: 'shot-3', wallId: 'w3' },
          { photoId: 'shot-4', wallId: 'w2' },
        ],
      }),
    );
  });

  it('keeps the photo when the delete is cancelled', async () => {
    const { fixture, c, deletePhoto } = create({ confirm: 'cancel' });
    await settle(fixture);
    c.stage.set('capture');
    c.facing.set('w1');
    await c.shoot('w1');
    await c.remove(c.allShots()[0]);
    expect(deletePhoto).not.toHaveBeenCalled();
    expect(c.allShots()).toHaveLength(1);
  });

  it('passes over the short sides of a box-out when turning right (ADR-120)', async () => {
    const { fixture, c } = create();
    await settle(fixture);
    expect(
      c.editor.addFeature(0, { kind: 'box-out', offsetMm: 1000, widthMm: 800, depthMm: 400 }),
    ).toBeNull();
    await settle(fixture);
    expect(c.walls()).toHaveLength(8);

    c.stage.set('capture');
    c.facing.set('w3');
    await c.shoot('w3');
    // w2 is a 400 mm side of the box-out, so the next wall to photograph is w1.
    expect(c.facing()).toBe('w1');
  });

  it('retakes a blurry photo from the check and checks again with the new one', async () => {
    const { fixture, c, takePhoto, reconstructions } = create({ photos: [photo('p1')], jobs: [job()] });
    await settle(fixture);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Some photos could be better');

    await c.retakeFor(job().check?.advice[0]);

    expect(takePhoto).toHaveBeenCalledOnce();
    expect(reconstructions.start).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ photos: [{ photoId: 'shot-1', wallId: 'w1' }] }),
    );
  });

  it('reviews with crops, a plan that finds rows, Remove and Untick all (ADR-125)', async () => {
    const found = (id: string, label: string) => ({
      id,
      label,
      photoId: 'p1',
      box: { x: 0.2, y: 0.4, w: 0.3, h: 0.3 },
      score: 0.6,
      wallId: 'w1',
      alongMm: 2000,
      extraMm: 0,
      catalogueItemId: `cat-${id}`,
      alternatives: [],
      position: { x: 2000, y: 600, elevationMm: 0 },
      rotationDeg: 0,
      dimensionsMm: { w: 1000, d: 500, h: 800 },
      anotherRoom: false,
      sightings: 1,
      suggested: true,
      isBox: false,
    });
    const reviewed = job({
      status: 'proposed',
      proposal: {
        schemaVersion: 1,
        items: [found('f1', 'sofa'), found('f2', 'chair')],
        openings: [],
        notInCatalogue: [],
        doorFound: false,
      },
    } as Partial<ReconstructionResponse>);
    const { fixture, c } = create({ photos: [photo('p1')], jobs: [reviewed] });
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('sc-photo-crop')).toHaveLength(2);
    expect(el.querySelector('sc-photo-crop canvas')?.getAttribute('aria-label')).toBe(
      'Where it was seen in photo 1',
    );

    // Ionic hands the button's aria-label to its inner native button; find Remove in the chair's row.
    const remove = [...(el.querySelector('#found-item-f2')?.querySelectorAll('ion-button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Remove',
    ) as HTMLElement;
    remove.click();
    await settle(fixture);
    expect([...c.jobs.choices().items.keys()]).toEqual(['f1']);
    expect(el.textContent).toContain('Furniture (1 of 2 kept)');
    expect(el.querySelector('#found-item-f2')?.classList.contains('found--off')).toBe(true);

    (
      [...el.querySelectorAll('ion-button')].find(
        (b) => b.textContent?.trim() === 'Untick all',
      ) as HTMLElement
    ).click();
    await settle(fixture);
    expect(c.jobs.choices().items.size).toBe(0);
    (
      [...el.querySelectorAll('ion-button')].find((b) => b.textContent?.trim() === 'Tick all') as HTMLElement
    ).click();
    await settle(fixture);
    expect(c.jobs.choices().items.size).toBe(2);

    const scroll = vi.fn();
    (el.querySelector('#found-item-f2') as HTMLElement).scrollIntoView = scroll;
    (
      el.querySelector('polygon.item:nth-of-type(2)') ?? el.querySelectorAll('polygon.item')[1]
    )?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await settle(fixture);
    expect(el.querySelector('#found-item-f2')?.classList.contains('found--picked')).toBe(true);
    expect(scroll).toHaveBeenCalledOnce();
  });
  it("offers a house room only Replace furniture when the current state isn't empty (ADR-141)", async () => {
    const proposed = job({
      status: 'proposed',
      proposal: { schemaVersion: 1, items: [], openings: [], notInCatalogue: [], doorFound: false },
    } as Partial<ReconstructionResponse>);
    for (const projectType of ['house', 'room'] as const) {
      const { fixture, c, reconstructions } = create({
        photos: [photo('p1')],
        jobs: [proposed],
        projectType,
      });
      await settle(fixture);
      await c.accept('current');
      await settle(fixture);
      expect(reconstructions.accept).toHaveBeenCalledOnce();
      const el = fixture.nativeElement as HTMLElement;
      const labels = [...el.querySelectorAll('ion-button')].map((b) => b.textContent?.trim());
      expect(labels).toContain('Replace furniture');
      expect(labels.includes('New design')).toBe(projectType === 'room');
      if (projectType === 'house') expect(el.textContent).toContain('made in the house editor');
      TestBed.resetTestingModule();
    }
  });
});
