import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ActionSheetController, AlertController, provideIonicAngular } from '@ionic/angular';
import { ReconstructionApi } from '@spacecraft/projects/reconstruction';
import { PHOTO_NOTICE_VERSION, ProjectsApi } from '@spacecraft/projects/state';
import { AccountService, AuthService } from '@spacecraft/shared/data-access';
import { downloadImage } from '@spacecraft/planner/feature';
import type { DesignSummary, PhotoResponse, ProjectResponse, RoomResponse } from '@spacecraft/shared/models';
import { of } from 'rxjs';
import { createImageShare, isCancelled, toBase64 } from './image-share';
import { PhotoCapture, extensionFor, isLocalWebPath } from './photo-capture';
import { ProjectPage } from './project.page';
import { RoomDesignsSection } from './room-designs.section';
import { RoomPhotosPage } from './room-photos.page';
import { RoomPage } from './room.page';

const design = (id: string, name: string): DesignSummary => ({
  id,
  roomId: 'r1',
  name,
  isCurrentState: id === 'd1',
  itemCount: 1,
  duplicatedFromId: null,
  thumbnailUrl: null,
  createdAt: `2026-12-03T10:00:0${id.length}Z`,
  updatedAt: '2026-12-03T10:00:00Z',
  version: `v-${id}`,
});

type ApiStub = Partial<Record<keyof ProjectsApi, ReturnType<typeof vi.fn>>>;

const project = (overrides: Partial<ProjectResponse> = {}): ProjectResponse => ({
  id: 'p1',
  name: 'Beach house',
  type: 'house',
  description: null,
  roomCount: 2,
  photoCount: 0,
  coverThumbnailUrl: null,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  deletedAt: null,
  recentColours: [],
  version: 'v',
  ...overrides,
});

const room = (id: string, sortOrder = 0): RoomResponse => ({
  id,
  projectId: 'p1',
  name: `Room ${id}`,
  floorLevel: 0,
  sortOrder,
  planRotationDeg: 0,
  ceilingHeightMm: 2500,
  geometry: {
    schemaVersion: 1,
    source: { provider: 'manual', providerVersion: 1 },
    ceilingHeightMm: 2500,
    corners: [
      { id: 'c1', x: 0, y: 0 },
      { id: 'c2', x: 3000, y: 0 },
    ],
    walls: [{ id: 'w1', from: 'c1', to: 'c2', thicknessMm: 100 }],
    openings: [],
  },
  templateId: null,
  photoCount: 0,
  designCount: 1,
  currentDesignId: 'd1',
  coverThumbnailUrl: null,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  version: 'r',
});

const photo = (id: string): PhotoResponse => ({
  id,
  roomId: 'r1',
  originalFileName: `${id}.jpg`,
  contentType: 'image/webp',
  sizeBytes: 100,
  width: 4,
  height: 3,
  wallTag: null,
  uploadedAt: '2026-12-03T10:00:00Z',
  url: `/media/${id}?sig=1`,
  thumbnailUrl: `/media/${id}-t?sig=1`,
  urlsExpireAt: '2026-12-03T10:05:00Z',
});

/** Ionic overlays are replaced by stubs that answer with a chosen action. */
function overlay(result: { data?: unknown; role?: string }) {
  return {
    create: vi.fn().mockResolvedValue({
      present: vi.fn().mockResolvedValue(undefined),
      onDidDismiss: vi.fn().mockResolvedValue(result),
    }),
  };
}

function setup(
  api: ApiStub,
  options: {
    consent?: number | null;
    capture?: Partial<PhotoCapture>;
    sheet?: { data?: unknown; role?: string };
    alert?: { role?: string; data?: unknown };
  } = {},
) {
  const actionSheets = overlay(options.sheet ?? {});
  const alerts = overlay(options.alert ?? {});
  TestBed.configureTestingModule({
    providers: [
      provideIonicAngular({ mode: 'md' }),
      provideRouter([{ path: '**', children: [] }]),
      { provide: ProjectsApi, useValue: { mediaUrl: (p: string | null) => p, ...api } },
      {
        provide: AuthService,
        useValue: {
          user: signal({
            displayName: 'Ada',
            photoConsentVersion: options.consent === undefined ? PHOTO_NOTICE_VERSION : options.consent,
          }),
        },
      },
      { provide: AccountService, useValue: { recordPhotoConsent: vi.fn().mockResolvedValue({}) } },
      // The room page's photo-job note; no job by default.
      { provide: ReconstructionApi, useValue: { list: vi.fn().mockResolvedValue([]) } },
      { provide: PhotoCapture, useValue: { native: true, ...options.capture } },
      { provide: ActionSheetController, useValue: actionSheets },
      { provide: AlertController, useValue: alerts },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  return { navigate, actionSheets, alerts };
}

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  fixture.detectChanges();
  await fixture.whenStable();
};

// Protected members are reached through an untyped handle in tests only.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handle = any;

describe('mobile photo capture helpers', () => {
  it('reads only local WebView paths', () => {
    expect(isLocalWebPath('https://localhost/_capacitor_file_/data/user/0/x.jpg')).toBe(true);
    expect(isLocalWebPath('https://localhost/_capacitor_content_/media/1')).toBe(true);
    expect(isLocalWebPath('blob:https://localhost/abc')).toBe(true);
    expect(isLocalWebPath('https://evil.example/x.jpg')).toBe(false);
    expect(isLocalWebPath('file:///data/x.jpg')).toBe(false);
  });

  it('names files by their type', () => {
    expect(extensionFor('image/png')).toBe('png');
    expect(extensionFor('image/HEIC')).toBe('heic');
    expect(extensionFor('')).toBe('jpg');
  });
});

describe('mobile ProjectPage', () => {
  it('lists rooms and moves one up through its action sheet', async () => {
    const reorderRooms = vi.fn().mockResolvedValue([room('b', 0), room('a', 1)]);
    const { actionSheets } = setup(
      {
        getProject: vi.fn().mockResolvedValue(project()),
        listRooms: vi.fn().mockResolvedValue([room('a', 0), room('b', 1)]),
        reorderRooms,
      },
      { sheet: { data: 'up' } },
    );
    const fixture = TestBed.createComponent(ProjectPage);
    fixture.componentRef.setInput('id', 'p1');
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    expect([...root.querySelectorAll('.room-link')].map((a) => a.textContent?.trim())).toEqual([
      'Room a',
      'Room b',
    ]);
    expect(root.querySelector('[data-testid="open-house"]')?.getAttribute('href')).toBe('/projects/p1/house');
    // An existing room opens straight in the editor (ADR-159).
    expect(root.querySelector('.room-link')?.getAttribute('href')).toBe('/projects/p1/house?room=a');
    // Ionic moves aria-label from the ion-button host to its inner button, so call the handler directly.
    await (fixture.componentInstance as Handle).roomActions(room('b', 1), false, true);
    await settle(fixture);

    const buttons = actionSheets.create.mock.calls[0][0].buttons.map((b: { text: string }) => b.text);
    expect(buttons).toEqual(['Photos', 'Rename', 'Move up', 'Delete room', 'Cancel']);
    expect(reorderRooms).toHaveBeenCalledWith('p1', ['b', 'a']);
  });

  it('deletes the project only when the alert is confirmed', async () => {
    const deleteProject = vi.fn().mockResolvedValue(undefined);
    const { navigate } = setup(
      {
        getProject: vi.fn().mockResolvedValue(project()),
        listRooms: vi.fn().mockResolvedValue([]),
        deleteProject,
      },
      { sheet: { data: 'delete' }, alert: { role: 'destructive' } },
    );
    const fixture = TestBed.createComponent(ProjectPage);
    fixture.componentRef.setInput('id', 'p1');
    await settle(fixture);

    await (fixture.componentInstance as Handle).projectActions();

    expect(deleteProject).toHaveBeenCalledWith('p1');
    expect(navigate).toHaveBeenCalledWith(['/'], expect.objectContaining({ replaceUrl: true }));
  });
});

describe('mobile RoomDesignsSection', () => {
  function create(api: ApiStub, options: Parameters<typeof setup>[1] = {}) {
    const handles = setup(
      {
        listDesigns: vi.fn().mockResolvedValue([design('d1', 'Current state'), design('d22', 'Proposal A')]),
        ...api,
      },
      options,
    );
    const fixture = TestBed.createComponent(RoomDesignsSection);
    fixture.componentRef.setInput('room', room('r1'));
    return { fixture, ...handles };
  }

  it('offers only safe actions for the current state, and copies it under a typed name', async () => {
    const duplicateDesign = vi.fn().mockResolvedValue(design('d333', 'Proposal B'));
    const { fixture, actionSheets, navigate } = create(
      { duplicateDesign },
      { sheet: { data: 'copy' }, alert: { role: 'confirm', data: { values: { name: ' Proposal B ' } } } },
    );
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect([...root.querySelectorAll('.room-link')].map((a) => a.textContent?.trim())).toEqual([
      'Current state',
      'Proposal A',
    ]);

    await (fixture.componentInstance as Handle).actions(design('d1', 'Current state'));
    await settle(fixture);

    const buttons = actionSheets.create.mock.calls[0][0].buttons.map((b: { text: string }) => b.text);
    expect(buttons).toEqual(['Open', 'Rename', 'Make a copy', 'Cancel']);
    expect(duplicateDesign).toHaveBeenCalledWith('d1', 'Proposal B');
    expect(navigate).toHaveBeenCalledWith(['/designs', 'd333']);
  });

  it('compares a proposal with the current state and deletes it only when confirmed', async () => {
    const deleteDesign = vi.fn().mockResolvedValue(undefined);
    const { fixture, actionSheets } = create(
      { deleteDesign },
      { sheet: { data: 'delete' }, alert: { role: 'destructive' } },
    );
    await settle(fixture);

    await (fixture.componentInstance as Handle).actions(design('d22', 'Proposal A'));
    await settle(fixture);

    const buttons = actionSheets.create.mock.calls[0][0].buttons.map((b: { text: string }) => b.text);
    expect(buttons).toEqual([
      'Open',
      'Rename',
      'Make a copy',
      'Compare with Current state',
      'Delete',
      'Cancel',
    ]);
    expect(deleteDesign).toHaveBeenCalledWith('d22');
    expect(
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('.room-link')].map((a) =>
        a.textContent?.trim(),
      ),
    ).toEqual(['Current state']);
  });

  it('starts a new design from the empty room', async () => {
    const createDesign = vi.fn().mockResolvedValue(design('d4444', 'Proposal B'));
    const { fixture } = create(
      { createDesign },
      { sheet: { data: '' }, alert: { role: 'confirm', data: { values: { name: 'Proposal B' } } } },
    );
    await settle(fixture);

    await (fixture.componentInstance as Handle).newDesign();

    expect(createDesign).toHaveBeenCalledWith('r1', 'Proposal B');
  });
});

describe('mobile image sharing', () => {
  it('downloads in a browser, and reads images as plain base64', async () => {
    expect(createImageShare(false)).toBe(downloadImage);
    expect(await toBase64(new Blob(['hello'], { type: 'image/png' }))).toBe(btoa('hello'));
  });

  it('treats closing the share sheet as a choice, not a failure', () => {
    expect(isCancelled(new Error('Share canceled'))).toBe(true);
    expect(isCancelled(new Error('Unable to write file'))).toBe(false);
  });
});

describe('mobile RoomPage', () => {
  it('is only the ways to start on the room: no designs and no photos', async () => {
    const listDesigns = vi.fn();
    setup({
      getRoom: vi.fn().mockResolvedValue(room('r1')),
      listPhotos: vi.fn().mockResolvedValue([]),
      getProject: vi.fn().mockResolvedValue(project()),
      listDesigns,
    });
    const fixture = TestBed.createComponent(RoomPage);
    fixture.componentRef.setInput('id', 'r1');
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    const links = [...root.querySelectorAll('ion-button')].map((b) => [
      b.textContent?.trim(),
      b.getAttribute('href'),
    ]);
    expect(links).toEqual([
      ['Create 3D room from photos', '/rooms/r1/from-photos'],
      ['Model the room', '/rooms/r1/plan'],
      ['Furnish and decorate', '/projects/p1/house?room=r1'],
    ]);
    expect(root.querySelector('h2, .gallery, .capture')).toBeNull();
    expect(listDesigns).not.toHaveBeenCalled();
  });
});

describe('mobile ProjectPage for a single room', () => {
  it('opens the room in the planner and lists its designs', async () => {
    setup({
      getProject: vi.fn().mockResolvedValue({ ...project(), type: 'room' }),
      listRooms: vi.fn().mockResolvedValue([room('r1')]),
      listDesigns: vi.fn().mockResolvedValue([design('d1', 'Current state')]),
    });
    const fixture = TestBed.createComponent(ProjectPage);
    fixture.componentRef.setInput('id', 'p1');
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.room-link')?.getAttribute('href')).toBe('/designs/d1');
    expect(root.querySelector('sc-room-designs')?.textContent).toContain('Current state');
  });

  it('goes to the first room of a new house once it is added, but not after later ones', async () => {
    const { navigate } = setup({
      getProject: vi.fn().mockResolvedValue(project()),
      listRooms: vi.fn().mockResolvedValue([]),
      createRoom: vi.fn().mockResolvedValue(room('n')),
    });
    const fixture = TestBed.createComponent(ProjectPage);
    fixture.componentRef.setInput('id', 'p1');
    await settle(fixture);
    const page = fixture.componentInstance as Handle;
    page.roomForm.patchValue({ name: 'Study' });
    await page.saveRoom();
    expect(navigate).toHaveBeenCalledWith(['/rooms', 'n']);
    navigate.mockClear();
    page.roomForm.patchValue({ name: 'Hall' });
    await page.saveRoom();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('mobile RoomPhotosPage', () => {
  function create(api: ApiStub, options: Parameters<typeof setup>[1] = {}) {
    setup(
      {
        getRoom: vi.fn().mockResolvedValue(room('r1')),
        listPhotos: vi.fn().mockResolvedValue([]),
        getProject: vi.fn().mockResolvedValue(project()),
        ...api,
      },
      options,
    );
    const fixture = TestBed.createComponent(RoomPhotosPage);
    fixture.componentRef.setInput('id', 'r1');
    return fixture;
  }

  it('takes a photo with the camera and uploads it', async () => {
    const file = new File(['x'], 'photo-1.jpg', { type: 'image/jpeg' });
    const uploadPhoto = vi.fn().mockReturnValue(of({ kind: 'done', photo: photo('new') }));
    const fixture = create({ uploadPhoto }, { capture: { takePhoto: vi.fn().mockResolvedValue(file) } });
    await settle(fixture);

    await (fixture.componentInstance as Handle).takePhoto();
    await settle(fixture);

    expect(uploadPhoto).toHaveBeenCalledWith('r1', file, 'photo-1.jpg');
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('.gallery li')).toHaveLength(1);
  });

  it('does not open the camera before consent is given', async () => {
    const takePhoto = vi.fn();
    const fixture = create({}, { consent: null, capture: { takePhoto } });
    await settle(fixture);
    const c = fixture.componentInstance as Handle;

    const taking = c.takePhoto();
    await settle(fixture);
    c.consentSheet().settle(); // "Not now"
    await taking;

    expect(takePhoto).not.toHaveBeenCalled();
  });

  it('asks the gallery for no more photos than the room has room for', async () => {
    const chooseFromGallery = vi.fn().mockResolvedValue([]);
    const fixture = create(
      { listPhotos: vi.fn().mockResolvedValue(Array.from({ length: 58 }, (_, i) => photo(`p${i}`))) },
      { capture: { chooseFromGallery } },
    );
    await settle(fixture);

    await (fixture.componentInstance as Handle).chooseFromGallery();

    expect(chooseFromGallery).toHaveBeenCalledWith(2);
  });

  it('explains a camera failure instead of failing silently', async () => {
    const fixture = create({}, { capture: { takePhoto: vi.fn().mockRejectedValue(new Error('No camera')) } });
    await settle(fixture);

    await (fixture.componentInstance as Handle).takePhoto();
    await settle(fixture);

    expect((fixture.nativeElement as HTMLElement).textContent).toContain("camera couldn't be opened");
  });

  it('deletes a photo only after confirmation', async () => {
    const deletePhoto = vi.fn().mockResolvedValue(undefined);
    const fixture = create(
      { listPhotos: vi.fn().mockResolvedValue([photo('a')]), deletePhoto },
      { alert: { role: 'cancel' } },
    );
    await settle(fixture);
    const c = fixture.componentInstance as Handle;

    await c.remove(photo('a'));
    expect(deletePhoto).not.toHaveBeenCalled();
  });
});

describe('mobile Phase 13 pages', () => {
  // The first import of the planner library compiles all of it, which takes most of a minute on a busy machine;
  // do it once here with its own budget, so each test's time is its own.
  beforeAll(async () => {
    await Promise.all([import('./room-wizard.page'), import('./plan-trace.page')]);
  }, 120_000);

  it("offers a house's Add room through the wizard or a floor plan", async () => {
    const { navigate, actionSheets } = setup(
      { getProject: vi.fn().mockResolvedValue(project()), listRooms: vi.fn().mockResolvedValue([]) },
      { sheet: { data: 'trace' } },
    );
    const fixture = TestBed.createComponent(ProjectPage);
    fixture.componentRef.setInput('id', 'p1');
    await settle(fixture);
    await (fixture.componentInstance as Handle).addRoom();
    const buttons = actionSheets.create.mock.calls[0][0].buttons.map((b: { text: string }) => b.text);
    expect(buttons).toEqual(['Start from scratch', 'Room wizard', 'Trace a floor plan', 'Cancel']);
    expect(navigate).toHaveBeenCalledWith(['/projects', 'p1', 'plans', 'new']);
  });

  it('adds the wizard room to the house with its design, then opens the planner in place of the wizard', async () => {
    const createRoom = vi.fn().mockResolvedValue(room('r9', 0));
    const { navigate } = setup({ createRoom, listWholeCatalogue: vi.fn().mockResolvedValue([]) });
    const { RoomWizardPage } = await import('./room-wizard.page');
    const fixture = TestBed.createComponent(RoomWizardPage);
    fixture.componentRef.setInput('id', 'p1');
    const result = { name: 'Study', roomType: 'office', geometry: { g: 1 }, scene: { s: 1 } };
    await (fixture.componentInstance as Handle).save(result);
    expect(createRoom).toHaveBeenCalledWith('p1', {
      name: 'Study',
      floorLevel: 0,
      templateId: null,
      geometry: result.geometry,
      scene: result.scene,
    });
    expect(navigate).toHaveBeenCalledWith(['/designs', room('r9', 0).currentDesignId], { replaceUrl: true });
  });

  describe('plan upload', () => {
    async function create(api: ApiStub, options: Parameters<typeof setup>[1] = {}) {
      const result = setup({ listFloorPlans: vi.fn().mockResolvedValue([]), ...api }, options);
      const { PlanTracePage } = await import('./plan-trace.page');
      const fixture = TestBed.createComponent(PlanTracePage);
      fixture.componentRef.setInput('id', 'p1');
      fixture.componentRef.setInput('planId', 'new');
      await settle(fixture);
      return { fixture, page: fixture.componentInstance as Handle, ...result };
    }

    it('does not open the camera before consent is given', async () => {
      const takePhoto = vi.fn();
      const { fixture, page } = await create({}, { consent: null, capture: { takePhoto } });
      const taking = page.takePhoto();
      await settle(fixture);
      // Ionic renders the sheet's content only on a device; its heading follows the purpose.
      expect(page.consent().purpose()).toBe('plan');
      page.consent().settle(); // "Not now"
      await taking;
      expect(takePhoto).not.toHaveBeenCalled();
    });

    it('asks for consent to read the plan when Find rooms needs it (ADR-156)', async () => {
      const { fixture, page } = await create({}, { consent: 3 });
      const asking = (page as unknown as { askReadConsent: () => Promise<boolean> }).askReadConsent();
      await settle(fixture);
      expect(page.consent().purpose()).toBe('read');
      page.consent().settle(); // "Not now"
      expect(await asking).toBe(false);
    });

    it('uploads a photographed plan and opens it for tracing', async () => {
      const file = new File(['x'], 'plan.jpg', { type: 'image/jpeg' });
      const uploadFloorPlan = vi.fn().mockResolvedValue({ id: 'fp3' });
      const { page, navigate } = await create(
        { uploadFloorPlan },
        { capture: { takePhoto: vi.fn().mockResolvedValue(file) } },
      );
      await page.takePhoto();
      expect(uploadFloorPlan).toHaveBeenCalledWith('p1', file, 'plan.jpg');
      expect(navigate).toHaveBeenCalledWith(['/projects', 'p1', 'plans', 'fp3'], { replaceUrl: true });
    });

    it('explains that a PDF needs to be a picture, and sends nothing', async () => {
      const uploadFloorPlan = vi.fn();
      const pdf = new File(['%PDF'], 'plan.pdf', { type: 'application/pdf' });
      const { fixture, page } = await create(
        { uploadFloorPlan },
        { capture: { chooseFromGallery: vi.fn().mockResolvedValue([pdf]) } },
      );
      await page.choose();
      await settle(fixture);
      expect(fixture.nativeElement.textContent).toContain('PDFs can’t be traced yet');
      expect(uploadFloorPlan).not.toHaveBeenCalled();
    });

    it('deletes an earlier plan only when the alert is confirmed', async () => {
      const deleteFloorPlan = vi.fn().mockResolvedValue(undefined);
      const plan = {
        id: 'fp1',
        originalFileName: 'ground.png',
        thumbnailUrl: '/t',
        uploadedAt: '2026-12-17T10:00:00Z',
        draft: { schemaVersion: 1, rooms: [] },
      };
      const { fixture, page } = await create(
        { listFloorPlans: vi.fn().mockResolvedValue([plan]), deleteFloorPlan },
        { alert: { role: 'cancel' } },
      );
      expect(fixture.nativeElement.textContent).toContain('ground.png');
      await page.remove(plan);
      expect(deleteFloorPlan).not.toHaveBeenCalled();
      TestBed.inject(AlertController).create = vi.fn().mockResolvedValue({
        present: vi.fn().mockResolvedValue(undefined),
        onDidDismiss: vi.fn().mockResolvedValue({ role: 'destructive' }),
      });
      await page.remove(plan);
      await settle(fixture);
      expect(deleteFloorPlan).toHaveBeenCalledWith('fp1');
      expect(fixture.nativeElement.textContent).not.toContain('ground.png');
    });
  });
});
