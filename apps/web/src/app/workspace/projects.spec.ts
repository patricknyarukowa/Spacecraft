import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ReconstructionApi, rememberTutorialSeen } from '@spacecraft/projects/reconstruction';
import { PHOTO_NOTICE_VERSION, ProjectsApi } from '@spacecraft/projects/state';
import { AccountService, ApiError, AuthService } from '@spacecraft/shared/data-access';
import type { DesignSummary, PhotoResponse, ProjectResponse, RoomResponse } from '@spacecraft/shared/models';
import { Project } from './project';
import { Projects } from './projects';
import { Room } from './room';
import { RoomFromPhotos } from './room-from-photos';

type ApiStub = Partial<Record<keyof ProjectsApi, ReturnType<typeof vi.fn>>>;

function project(overrides: Partial<ProjectResponse> = {}): ProjectResponse {
  return {
    id: 'p1',
    name: 'Beach house',
    type: 'house',
    description: null,
    roomCount: 1,
    photoCount: 2,
    coverThumbnailUrl: null,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    deletedAt: null,
    recentColours: [],
    version: 'v1',
    ...overrides,
  };
}

function room(id: string, overrides: Partial<RoomResponse> = {}): RoomResponse {
  return {
    id,
    projectId: 'p1',
    name: `Room ${id}`,
    floorLevel: 0,
    sortOrder: 0,
    ceilingHeightMm: 2500,
    geometry: {
      schemaVersion: 1,
      source: { provider: 'manual', providerVersion: 1 },
      ceilingHeightMm: 2500,
      corners: [
        { id: 'c1', x: 0, y: 0 },
        { id: 'c2', x: 3000, y: 0 },
        { id: 'c3', x: 3000, y: 4500 },
        { id: 'c4', x: 0, y: 4500 },
      ],
      walls: [
        { id: 'w1', from: 'c1', to: 'c2', thicknessMm: 100 },
        { id: 'w2', from: 'c2', to: 'c3', thicknessMm: 100 },
        { id: 'w3', from: 'c3', to: 'c4', thicknessMm: 100 },
        { id: 'w4', from: 'c4', to: 'c1', thicknessMm: 100 },
      ],
      openings: [],
    },
    templateId: null,
    photoCount: 0,
    designCount: 1,
    currentDesignId: 'd1',
    coverThumbnailUrl: null,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    version: 'r1',
    ...overrides,
  };
}

function photo(id: string): PhotoResponse {
  return {
    id,
    roomId: 'r1',
    originalFileName: `${id}.jpg`,
    contentType: 'image/webp',
    sizeBytes: 2048,
    width: 1600,
    height: 1200,
    wallTag: null,
    uploadedAt: '2026-12-03T10:00:00Z',
    url: `/media/${id}?sig=1`,
    thumbnailUrl: `/media/${id}-t?sig=1`,
    urlsExpireAt: '2026-12-03T10:05:00Z',
  };
}

function designSummary(id: string, name: string, overrides: Partial<DesignSummary> = {}): DesignSummary {
  return {
    id,
    roomId: 'r1',
    name,
    isCurrentState: id === 'd1',
    itemCount: 2,
    duplicatedFromId: null,
    thumbnailUrl: id === 'd1' ? `/media/${id}-render?sig=1` : null,
    createdAt: `2026-12-03T10:00:0${id.length}Z`,
    updatedAt: '2026-12-03T10:00:00Z',
    version: `v-${id}`,
    ...overrides,
  };
}

const paged = (items: ProjectResponse[]) => ({ items, page: 1, pageSize: 24, totalCount: items.length });

function setup(
  api: ApiStub,
  consentVersion: number | null = PHOTO_NOTICE_VERSION,
  account: Partial<AccountService> = {},
) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '**', children: [] }]),
      { provide: ProjectsApi, useValue: { mediaUrl: (p: string | null) => p, ...api } },
      {
        provide: AuthService,
        useValue: {
          user: signal({
            id: 'u1',
            displayName: 'Ada Lovelace',
            roles: ['User'],
            photoConsentVersion: consentVersion,
          }),
        },
      },
      // The room page's photo-job note; no job by default.
      {
        provide: ReconstructionApi,
        useValue: {
          list: vi.fn().mockResolvedValue([]),
          capabilities: vi.fn().mockResolvedValue({ enabled: true }),
        },
      },
      { provide: AccountService, useValue: account },
    ],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  return { navigate };
}

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  fixture.detectChanges();
  await fixture.whenStable();
};

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!button) throw new Error(`No button "${text}"`);
  return button as HTMLButtonElement;
}

function type(
  input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
  event = 'input',
) {
  input.value = value;
  input.dispatchEvent(new Event(event));
  input.dispatchEvent(new Event('blur'));
}

describe('Projects dashboard', () => {
  it('greets the person, lists projects and shows an empty state when there are none', async () => {
    const listProjects = vi
      .fn()
      .mockResolvedValueOnce(paged([project()]))
      .mockResolvedValue(paged([]));
    setup({ listProjects });
    const fixture = TestBed.createComponent(Projects);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('h1')?.textContent).toContain('Hello, Ada');
    const tile = root.querySelector('.tile') as HTMLElement;
    expect(tile.querySelector('a')?.getAttribute('href')).toBe('/app/projects/p1');
    expect(tile.textContent).toContain('1 room');
    expect(tile.textContent).toContain('2 photos');

    buttonByText(root, 'Recently deleted projects').click();
    await settle(fixture);
    expect(listProjects).toHaveBeenLastCalledWith(expect.objectContaining({ deleted: true, page: 1 }));
    expect(root.textContent).toContain('Nothing here');
  });

  it('creates a single-room project from a template and opens it', async () => {
    const createProject = vi.fn().mockResolvedValue(project({ id: 'p9', type: 'room' }));
    const { navigate } = setup({
      listProjects: vi.fn().mockResolvedValue(paged([])),
      listTemplates: vi.fn().mockResolvedValue([{ id: 't1', name: 'Galley kitchen' }]),
      createProject,
    });
    const fixture = TestBed.createComponent(Projects);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    buttonByText(root.querySelector('.page__header') as HTMLElement, 'New project').click();
    await settle(fixture);
    const dialog = root.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.open).toBe(true);

    buttonByText(dialog, 'Create project').click();
    await settle(fixture);
    expect(createProject).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('required');

    type(dialog.querySelector('input[formcontrolname="name"]') as HTMLInputElement, '  Studio  ');
    type(dialog.querySelector('select[formcontrolname="templateId"]') as HTMLSelectElement, 't1', 'change');
    buttonByText(dialog, 'Create project').click();
    await settle(fixture);

    expect(createProject).toHaveBeenCalledWith({
      name: 'Studio',
      type: 'room',
      description: null,
      templateId: 't1',
    });
    expect(navigate).toHaveBeenCalledWith(['/app/projects', 'p9']);
  });

  it('offers undo after a delete elsewhere and restores from recently deleted', async () => {
    const listProjects = vi.fn().mockResolvedValue(paged([project({ deletedAt: '2026-12-02T10:00:00Z' })]));
    const restoreProject = vi.fn().mockResolvedValue(project());
    setup({ listProjects, restoreProject });
    const fixture = TestBed.createComponent(Projects);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    buttonByText(root, 'Recently deleted projects').click();
    await settle(fixture);

    expect(root.textContent).toContain('Erased after');
    buttonByText(root, 'Restore').click();
    await settle(fixture);
    expect(restoreProject).toHaveBeenCalledWith('p1');
    expect(root.textContent).toContain('has been restored');
  });
});

describe('Project page', () => {
  function create(api: ApiStub) {
    const result = setup(api);
    const fixture = TestBed.createComponent(Project);
    fixture.componentRef.setInput('id', 'p1');
    return { fixture, ...result };
  }

  it('lists rooms by floor with their size, and reorders with labelled buttons', async () => {
    const reorderRooms = vi
      .fn()
      .mockImplementation((_: string, ids: string[]) =>
        Promise.resolve(ids.map((id, i) => room(id, { sortOrder: i }))),
      );
    const getProject = vi.fn().mockResolvedValue(project({ roomCount: 2 }));
    const { fixture } = create({
      getProject,
      listRooms: vi
        .fn()
        .mockResolvedValue([room('a'), room('b', { sortOrder: 1 }), room('c', { floorLevel: 1 })]),
      reorderRooms,
    });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    expect([...root.querySelectorAll('.floor h2')].map((h) => h.textContent?.trim())).toEqual([
      'Ground floor',
      'First floor',
    ]);
    expect(root.textContent).toContain('3 × 4.5 m');
    expect(getProject).toHaveBeenCalledTimes(1);
    const up = root.querySelector('[aria-label="Move Room a up"]') as HTMLButtonElement;
    expect(up.disabled).toBe(true);
    (root.querySelector('[aria-label="Move Room b up"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(reorderRooms).toHaveBeenCalledWith('p1', ['b', 'a', 'c']);
  });

  it('adds a room on a chosen floor', async () => {
    const createRoom = vi.fn().mockResolvedValue(room('n', { name: 'Study', floorLevel: 1 }));
    const { fixture } = create({
      getProject: vi.fn().mockResolvedValue(project({ roomCount: 0 })),
      listRooms: vi.fn().mockResolvedValue([]),
      listTemplates: vi.fn().mockResolvedValue([]),
      createRoom,
    });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    buttonByText(root.querySelector('.page__header') as HTMLElement, 'Add room').click();
    await settle(fixture);

    const dialog = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    type(dialog.querySelector('input') as HTMLInputElement, 'Study');
    const floor = dialog.querySelector('select[formcontrolname="floorLevel"]') as HTMLSelectElement;
    floor.selectedIndex = [...floor.options].findIndex((o) => o.textContent?.trim() === 'First floor');
    floor.dispatchEvent(new Event('change'));
    buttonByText(dialog, 'Add room').click();
    await settle(fixture);

    expect(createRoom).toHaveBeenCalledWith('p1', { name: 'Study', floorLevel: 1, templateId: null });
    expect(root.textContent).toContain('Study');
  });

  it('shows not found for a project that is not yours', async () => {
    const notFound = new ApiError(404, 'not_found', 'Not found', null, {});
    const { fixture } = create({
      getProject: vi.fn().mockRejectedValue(notFound),
      listRooms: vi.fn().mockRejectedValue(notFound),
    });
    await settle(fixture);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Project not found');
  });

  it('deletes the project after confirmation and returns to the dashboard with a notice', async () => {
    const deleteProject = vi.fn().mockResolvedValue(undefined);
    const { fixture, navigate } = create({
      getProject: vi.fn().mockResolvedValue(project()),
      listRooms: vi.fn().mockResolvedValue([room('a')]),
      deleteProject,
    });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    buttonByText(root.querySelector('.page__header') as HTMLElement, 'Delete').click();
    await settle(fixture);
    expect(deleteProject).not.toHaveBeenCalled();
    buttonByText(root, 'Delete project').click();
    await settle(fixture);

    expect(deleteProject).toHaveBeenCalledWith('p1');
    expect(navigate).toHaveBeenCalledWith(
      ['/app/projects'],
      expect.objectContaining({ state: expect.anything() }),
    );
  });
});

describe('Room page', () => {
  function create(
    api: ApiStub,
    consent: number | null = PHOTO_NOTICE_VERSION,
    account: Partial<AccountService> = {},
  ) {
    setup(
      {
        getRoom: vi.fn().mockResolvedValue(room('r1')),
        listPhotos: vi.fn().mockResolvedValue([photo('a')]),
        getProject: vi.fn().mockResolvedValue(project()),
        listDesigns: vi.fn().mockResolvedValue([designSummary('d1', 'Current state')]),
        ...api,
      },
      consent,
      account,
    );
    const fixture = TestBed.createComponent(Room);
    fixture.componentRef.setInput('id', 'r1');
    return fixture;
  }

  function drop(target: Element, files: File[]) {
    const event = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown };
    Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'] } });
    target.dispatchEvent(event);
  }

  it('shows photos with labelled wall choices and tags them', async () => {
    const tagPhoto = vi.fn().mockResolvedValue({ ...photo('a'), wallTag: 'w2' });
    const fixture = create({ tagPhoto });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('nav[aria-label="Breadcrumb"]')?.textContent).toContain('Beach house');
    const img = root.querySelector('.gallery img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/media/a-t?sig=1');
    expect(img.alt).toBe('Photo a.jpg');
    const select = root.querySelector('.photo__tag select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent?.trim())).toEqual([
      'Which wall?',
      'Wall 1',
      'Wall 2',
      'Wall 3',
      'Wall 4',
    ]);
    type(select, 'w2', 'change');
    await settle(fixture);
    expect(tagPhoto).toHaveBeenCalledWith('a', 'w2');
  });

  it('asks for consent before the first upload and sends nothing if declined', async () => {
    const uploadPhoto = vi.fn();
    const fixture = create({ uploadPhoto }, null, { recordPhotoConsent: vi.fn() });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    drop(root.querySelector('.dropzone') as HTMLElement, [new File(['x'], 'a.jpg', { type: 'image/jpeg' })]);
    await settle(fixture);
    const consent = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    expect(consent.textContent).toContain('Before you add photos');
    expect(consent.querySelector('a')?.getAttribute('href')).toBe('/privacy#photos');
    buttonByText(consent, 'Not now').click();
    await settle(fixture);

    expect(uploadPhoto).not.toHaveBeenCalled();
    expect(root.querySelector('.uploads')).toBeNull();
  });

  it('records consent, then uploads the dropped photos', async () => {
    const { of } = await import('rxjs');
    const uploadPhoto = vi.fn().mockReturnValue(of({ kind: 'done', photo: photo('new') }));
    const recordPhotoConsent = vi.fn().mockResolvedValue({});
    const fixture = create({ uploadPhoto }, null, { recordPhotoConsent });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    drop(root.querySelector('.dropzone') as HTMLElement, [new File(['x'], 'b.jpg', { type: 'image/jpeg' })]);
    await settle(fixture);
    buttonByText(root, 'I agree, add photos').click();
    await settle(fixture);

    expect(recordPhotoConsent).toHaveBeenCalledWith(PHOTO_NOTICE_VERSION);
    expect(uploadPhoto).toHaveBeenCalledWith('r1', expect.any(File), 'b.jpg');
    expect(root.querySelectorAll('.gallery li')).toHaveLength(2);
  });

  it('refuses unsupported files without uploading them', async () => {
    const uploadPhoto = vi.fn();
    const fixture = create({ uploadPhoto });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    drop(root.querySelector('.dropzone') as HTMLElement, [
      new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }),
    ]);
    await settle(fixture);

    expect(uploadPhoto).not.toHaveBeenCalled();
    expect(root.querySelector('.upload--failed')?.textContent).toContain('Only JPEG, PNG, WebP and HEIC');
  });

  it('lists designs with their render, and makes a copy that opens in the planner', async () => {
    const duplicateDesign = vi.fn().mockResolvedValue(designSummary('d22', 'Proposal A'));
    const fixture = create({ duplicateDesign });
    const { navigate } = { navigate: vi.mocked(TestBed.inject(Router).navigate) };
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    const designs = root.querySelector('ul[aria-label="Designs"]') as HTMLElement;
    expect(designs.querySelector('h3')?.textContent?.trim()).toBe('Current state');
    expect(designs.querySelector('img')?.getAttribute('src')).toBe('/media/d1-render?sig=1');
    expect(root.querySelector('a[href^="/app/compare"]')).toBeNull();

    buttonByText(root.querySelector('.designs__actions') as HTMLElement, 'New design').click();
    await settle(fixture);
    const dialog = root.querySelector('dialog[aria-labelledby="design-dialog-title"]') as HTMLElement;
    expect((dialog.querySelector('input') as HTMLInputElement).value).toBe('Proposal A');
    expect((dialog.querySelector('select') as HTMLSelectElement).value).toBe('d1');
    buttonByText(dialog, 'Create design').click();
    await settle(fixture);

    expect(duplicateDesign).toHaveBeenCalledWith('d1', 'Proposal A');
    expect(navigate).toHaveBeenCalledWith(['/app/designs', 'd22']);
  });

  it('renames, compares and deletes proposals, but never deletes the current state', async () => {
    const listDesigns = vi
      .fn()
      .mockResolvedValue([designSummary('d1', 'Current state'), designSummary('d22', 'Proposal A')]);
    const renameDesign = vi.fn().mockResolvedValue(designSummary('d22', 'Sage walls'));
    const deleteDesign = vi.fn().mockResolvedValue(undefined);
    const fixture = create({ listDesigns, renameDesign, deleteDesign });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('[aria-label="Delete Current state"]')).toBeNull();
    expect(
      root.querySelector('a[aria-label="Compare Proposal A with Current state"]')?.getAttribute('href'),
    ).toBe('/app/compare?a=d1&b=d22');

    (root.querySelector('[aria-label="Rename Proposal A"]') as HTMLButtonElement).click();
    await settle(fixture);
    const dialog = root.querySelector('dialog[aria-labelledby="design-dialog-title"]') as HTMLElement;
    expect(dialog.querySelector('select')).toBeNull();
    type(dialog.querySelector('input') as HTMLInputElement, 'Sage walls');
    buttonByText(dialog, 'Save').click();
    await settle(fixture);
    expect(renameDesign).toHaveBeenCalledWith('d22', 'Sage walls', 'v-d22');
    expect(root.querySelector('ul[aria-label="Designs"]')?.textContent).toContain('Sage walls');

    (root.querySelector('[aria-label="Delete Sage walls"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(deleteDesign).not.toHaveBeenCalled();
    buttonByText(root, 'Delete design').click();
    await settle(fixture);
    expect(deleteDesign).toHaveBeenCalledWith('d22');
    expect(root.querySelector('ul[aria-label="Designs"]')?.textContent).not.toContain('Sage walls');
  });

  it('deletes a photo only after confirmation', async () => {
    const deletePhoto = vi.fn().mockResolvedValue(undefined);
    const fixture = create({ deletePhoto });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    (root.querySelector('[aria-label="Delete a.jpg"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(deletePhoto).not.toHaveBeenCalled();
    buttonByText(root, 'Delete photo').click();
    await settle(fixture);
    expect(deletePhoto).toHaveBeenCalledWith('a');
    expect(root.textContent).toContain('No photos yet');
  });

  it('fetches fresh links once when an image fails to load', async () => {
    const listPhotos = vi.fn().mockResolvedValue([photo('a')]);
    const fixture = create({ listPhotos });
    await settle(fixture);
    const img = (fixture.nativeElement as HTMLElement).querySelector('.gallery img') as HTMLImageElement;
    expect(listPhotos).toHaveBeenCalledTimes(1); // loading must not re-trigger itself

    img.dispatchEvent(new Event('error'));
    img.dispatchEvent(new Event('error'));
    await settle(fixture);
    expect(listPhotos).toHaveBeenCalledTimes(2);
  });
});

describe('Room from photos page', () => {
  function create(api: ApiStub) {
    // The tutorial opens by itself only the first time.
    rememberTutorialSeen(true);
    setup({
      getRoom: vi.fn().mockResolvedValue(room('r1')),
      listPhotos: vi.fn().mockResolvedValue([{ ...photo('a'), wallTag: 'w2' }, photo('b')]),
      getProject: vi.fn().mockResolvedValue(project()),
      ...api,
    });
    const fixture = TestBed.createComponent(RoomFromPhotos);
    fixture.componentRef.setInput('id', 'r1');
    return fixture;
  }
  afterEach(() => rememberTutorialSeen(false));

  const rows = (root: HTMLElement) => [...root.querySelectorAll('ul[aria-label="Photos to use"] li')];
  const check = (root: HTMLElement) => buttonByText(root, 'Check photos');

  it("picks each photo's wall straight from its list, with no tick box first", async () => {
    const fixture = create({});
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    expect(rows(root)).toHaveLength(2);
    expect(root.querySelector('ul[aria-label="Photos to use"] input[type="checkbox"]')).toBeNull();
    const [first, second] = rows(root).map((r) => r.querySelector('select') as HTMLSelectElement);
    expect(first.disabled || second.disabled).toBe(false);
    // A photo tagged with a wall on the room page starts with it; one without a wall isn't used.
    expect(first.value).toBe('w2');
    expect(second.value).toBe('');
    expect(check(root).disabled).toBe(false);

    type(first, '', 'change');
    await settle(fixture);
    expect(check(root).disabled).toBe(true);
    expect(root.textContent).toContain('Choose the wall shown in at least one photo.');
    type(second, 'w3', 'change');
    await settle(fixture);
    expect(check(root).disabled).toBe(false);
  });

  it('deletes a photo from the list only after confirmation', async () => {
    const deletePhoto = vi.fn().mockResolvedValue(undefined);
    const fixture = create({ deletePhoto });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    (root.querySelector('[aria-label="Delete photo 1"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(deletePhoto).not.toHaveBeenCalled();
    buttonByText(root, 'Delete photo').click();
    await settle(fixture);
    expect(deletePhoto).toHaveBeenCalledWith('a');
    expect(rows(root)).toHaveLength(1);
    // The deleted photo's wall no longer counts: nothing is chosen.
    expect(check(root).disabled).toBe(true);
  });
});
