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
import { RoomPhotos } from './room-photos';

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
    planRotationDeg: 0,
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
  reconstructions?: Record<string, ReturnType<typeof vi.fn>>,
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
        useValue: reconstructions ?? {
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
      listRooms: vi.fn().mockResolvedValue([room('r9', { projectId: 'p9' })]),
    });
    const fixture = TestBed.createComponent(Projects);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    buttonByText(root.querySelector('.page__header') as HTMLElement, 'New project').click();
    await settle(fixture);
    const dialog = root.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Room wizard');
    expect(dialog.textContent).toContain('Trace a floor plan');
    (dialog.querySelector('[data-choice="scratch"]') as HTMLButtonElement).click();
    await settle(fixture);
    // The chosen button is gone; focus moves on to the form instead of being lost.
    expect(document.activeElement).toBe(dialog.querySelector('input[formcontrolname="name"]'));

    buttonByText(dialog, 'Create project').click();
    await settle(fixture);
    expect(createProject).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('required');

    type(dialog.querySelector('input[formcontrolname="name"]') as HTMLInputElement, '  Studio  ');
    type(dialog.querySelector('select[formcontrolname="templateId"]') as HTMLSelectElement, 't1', 'change');
    // A single room has no ground to choose (PLAN section 21.3).
    expect(dialog.querySelector('input[formcontrolname="ground"]')).toBeNull();
    buttonByText(dialog, 'Create project').click();
    await settle(fixture);

    expect(createProject).toHaveBeenCalledWith({
      name: 'Studio',
      type: 'room',
      description: null,
      templateId: 't1',
      ground: null,
    });
    // How to start on its room comes next (ADR-159).
    expect(navigate).toHaveBeenCalledWith(['/app/rooms', 'r9']);
  });

  it('opens the room wizard from New project, without creating anything yet', async () => {
    const createProject = vi.fn();
    const { navigate } = setup({ listProjects: vi.fn().mockResolvedValue(paged([])), createProject });
    const fixture = TestBed.createComponent(Projects);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    buttonByText(root.querySelector('.page__header') as HTMLElement, 'New project').click();
    await settle(fixture);
    (root.querySelector('[data-choice="wizard"]') as HTMLButtonElement).click();
    await settle(fixture);

    expect(navigate).toHaveBeenCalledWith(['/app/new/wizard']);
    expect(createProject).not.toHaveBeenCalled();
    expect((root.querySelector('dialog') as HTMLDialogElement).open).toBe(false);
  });

  it('starts a house from scratch on flat ground unless sloped is chosen', async () => {
    const createProject = vi.fn().mockResolvedValue(project({ id: 'p8' }));
    setup({ listProjects: vi.fn().mockResolvedValue(paged([])), createProject });
    const fixture = TestBed.createComponent(Projects);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    buttonByText(root.querySelector('.page__header') as HTMLElement, 'New project').click();
    await settle(fixture);
    (root.querySelector('[data-choice="scratch"]') as HTMLButtonElement).click();
    await settle(fixture);
    const dialog = root.querySelector('dialog') as HTMLDialogElement;
    type(dialog.querySelector('input[formcontrolname="name"]') as HTMLInputElement, 'Farmhouse');
    (dialog.querySelector('input[formcontrolname="type"][value="house"]') as HTMLInputElement).click();
    await settle(fixture);
    const flat = dialog.querySelector('input[formcontrolname="ground"][value="flat"]') as HTMLInputElement;
    expect(flat.checked).toBe(true);
    buttonByText(dialog, 'Create project').click();
    await settle(fixture);
    expect(createProject).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'house', ground: 'flat' }),
    );
  });

  it('starts a house from a floor plan: asks for a name and the ground, then goes to the upload', async () => {
    const createProject = vi.fn().mockResolvedValue(project({ id: 'p7' }));
    const { navigate } = setup({ listProjects: vi.fn().mockResolvedValue(paged([])), createProject });
    const fixture = TestBed.createComponent(Projects);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    buttonByText(root.querySelector('.page__header') as HTMLElement, 'New project').click();
    await settle(fixture);
    (root.querySelector('[data-choice="trace"]') as HTMLButtonElement).click();
    await settle(fixture);
    const dialog = root.querySelector('dialog') as HTMLDialogElement;
    // No room-or-house choice and no template: only the ground.
    expect(dialog.querySelector('input[formcontrolname="type"]')).toBeNull();
    expect(dialog.querySelector('select')).toBeNull();
    type(dialog.querySelector('input[formcontrolname="name"]') as HTMLInputElement, 'Our house');
    (dialog.querySelector('[data-testid="ground-sloped"]') as HTMLInputElement).click();
    await settle(fixture);
    buttonByText(dialog, 'Next: upload the plan').click();
    await settle(fixture);

    expect(createProject).toHaveBeenCalledWith({
      name: 'Our house',
      type: 'house',
      description: null,
      templateId: null,
      ground: 'sloped',
    });
    expect(navigate).toHaveBeenCalledWith(['/app/projects', 'p7', 'plans', 'new']);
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
    expect(root.querySelector('[data-testid="open-house"]')?.getAttribute('href')).toBe(
      '/app/projects/p1/house',
    );
    expect(getProject).toHaveBeenCalledTimes(1);
    const up = root.querySelector('[aria-label="Move Room a up"]') as HTMLButtonElement;
    expect(up.disabled).toBe(true);
    (root.querySelector('[aria-label="Move Room b up"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(reorderRooms).toHaveBeenCalledWith('p1', ['b', 'a', 'c']);
  });

  it('opens a house room straight in the house editor, and its photos from the camera button', async () => {
    const { fixture } = create({
      getProject: vi.fn().mockResolvedValue(project()),
      listRooms: vi.fn().mockResolvedValue([room('a')]),
    });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.tile__link')?.getAttribute('href')).toBe('/app/projects/p1/house?room=a');
    expect(root.querySelector('[aria-label="Photos of Room a"]')?.getAttribute('href')).toBe(
      '/app/rooms/a/photos',
    );
    expect(root.querySelector('sc-room-designs')).toBeNull();
  });

  it.each([
    { existing: [], next: [['/app/rooms', 'n']] },
    { existing: [room('a')], next: [] },
  ])('adds a room on a chosen floor; only the first goes on to its own step', async ({ existing, next }) => {
    const createRoom = vi.fn().mockResolvedValue(room('n', { name: 'Study', floorLevel: 1 }));
    const { fixture, navigate } = create({
      getProject: vi.fn().mockResolvedValue(project({ roomCount: 0 })),
      listRooms: vi.fn().mockResolvedValue(existing),
      listTemplates: vi.fn().mockResolvedValue([]),
      createRoom,
    });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    buttonByText(root.querySelector('.page__header') as HTMLElement, 'Add room').click();
    await settle(fixture);

    const dialog = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    (dialog.querySelector('[data-choice="scratch"]') as HTMLButtonElement).click();
    await settle(fixture);
    type(dialog.querySelector('input') as HTMLInputElement, 'Study');
    const floor = dialog.querySelector('select[formcontrolname="floorLevel"]') as HTMLSelectElement;
    floor.selectedIndex = [...floor.options].findIndex((o) => o.textContent?.trim() === 'First floor');
    floor.dispatchEvent(new Event('change'));
    buttonByText(dialog, 'Add room').click();
    await settle(fixture);

    expect(createRoom).toHaveBeenCalledWith('p1', { name: 'Study', floorLevel: 1, templateId: null });
    expect(root.textContent).toContain('Study');
    expect(navigate.mock.calls.map((c) => c[0])).toEqual(next);
  });

  it("offers a house's Add room through the wizard or a floor plan too", async () => {
    const { fixture, navigate } = create({
      getProject: vi.fn().mockResolvedValue(project()),
      listRooms: vi.fn().mockResolvedValue([]),
      listTemplates: vi.fn().mockResolvedValue([]),
    });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const addRoom = () =>
      buttonByText(root.querySelector('.page__header') as HTMLElement, 'Add room').click();

    addRoom();
    await settle(fixture);
    (root.querySelector('dialog[open] [data-choice="wizard"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(navigate).toHaveBeenLastCalledWith(['/app/projects', 'p1', 'wizard']);

    addRoom();
    await settle(fixture);
    (root.querySelector('dialog[open] [data-choice="trace"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(navigate).toHaveBeenLastCalledWith(['/app/projects', 'p1', 'plans', 'new']);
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

describe('Single-room project page', () => {
  function create(api: ApiStub) {
    setup({
      getProject: vi.fn().mockResolvedValue(project({ type: 'room' })),
      listRooms: vi.fn().mockResolvedValue([room('r1')]),
      listDesigns: vi.fn().mockResolvedValue([designSummary('d1', 'Current state')]),
      ...api,
    });
    const fixture = TestBed.createComponent(Project);
    fixture.componentRef.setInput('id', 'p1');
    return fixture;
  }

  it('opens the room straight in the planner', async () => {
    const fixture = create({});
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.tile__link')?.getAttribute('href')).toBe('/app/designs/d1');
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
});

describe('Room page', () => {
  function create(type: 'house' | 'room') {
    const api = {
      getRoom: vi.fn().mockResolvedValue(room('r1')),
      listPhotos: vi.fn().mockResolvedValue([photo('a')]),
      getProject: vi.fn().mockResolvedValue(project({ type })),
      listDesigns: vi.fn().mockResolvedValue([]),
    };
    setup(api);
    const fixture = TestBed.createComponent(Room);
    fixture.componentRef.setInput('id', 'r1');
    return { fixture, api };
  }

  it.each([
    { type: 'house' as const, furnish: '/app/projects/p1/house?room=r1' },
    { type: 'room' as const, furnish: '/app/designs/d1' },
  ])('is only the ways to start on a $type room: no designs and no photos', async ({ type, furnish }) => {
    const { fixture, api } = create(type);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('.sc-eyebrow')?.textContent).toContain('Ground floor');
    const links = [...root.querySelectorAll('.page__actions a')].map((a) => [
      a.textContent?.trim(),
      a.getAttribute('href'),
    ]);
    expect(links).toEqual([
      ['Create 3D room from photos', '/app/rooms/r1/from-photos'],
      ['Model the room', '/app/rooms/r1/plan'],
      ['Furnish and decorate', furnish],
    ]);
    expect(root.querySelector('h2, .dropzone, .gallery, input[type="file"]')).toBeNull();
    expect(api.listDesigns).not.toHaveBeenCalled();
  });
});

describe('Room photos page', () => {
  function create(
    api: ApiStub,
    consent: number | null = PHOTO_NOTICE_VERSION,
    account: Partial<AccountService> = {},
  ) {
    setup(
      {
        getRoom: vi.fn().mockResolvedValue(room('r1')),
        listPhotos: vi.fn().mockResolvedValue([photo('a')]),
        getProject: vi.fn().mockResolvedValue(project({ type: 'room' })),
        ...api,
      },
      consent,
      account,
    );
    const fixture = TestBed.createComponent(RoomPhotos);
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

    const path = [...root.querySelectorAll('nav[aria-label="Breadcrumb"] li')];
    expect(path.map((li) => li.textContent?.trim())).toEqual([
      'Projects',
      'Beach house',
      'Photos of Room r1',
    ]);
    expect(path.at(-1)?.getAttribute('aria-current')).toBe('page');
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

  it('counts a running upload as unsaved work, for the idle sign-out', async () => {
    const { NEVER } = await import('rxjs');
    const fixture = create({ uploadPhoto: vi.fn().mockReturnValue(NEVER) });
    await settle(fixture);
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(false);

    drop((fixture.nativeElement as HTMLElement).querySelector('.dropzone') as HTMLElement, [
      new File(['x'], 'b.jpg', { type: 'image/jpeg' }),
    ]);
    await settle(fixture);
    expect(fixture.componentInstance.hasUnsavedChanges()).toBe(true);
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
  function create(api: ApiStub, reconstructions?: Record<string, ReturnType<typeof vi.fn>>) {
    // The tutorial opens by itself only the first time.
    rememberTutorialSeen(true);
    setup(
      {
        getRoom: vi.fn().mockResolvedValue(room('r1')),
        listPhotos: vi.fn().mockResolvedValue([{ ...photo('a'), wallTag: 'w2' }, photo('b')]),
        getProject: vi.fn().mockResolvedValue(project()),
        ...api,
      },
      PHOTO_NOTICE_VERSION,
      {},
      reconstructions,
    );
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

  it("offers a house room only Replace furniture when the current state isn't empty (ADR-141)", async () => {
    const reviewed = (type: 'house' | 'room') => {
      const geometry = room('r1').geometry;
      const job = {
        id: 'j1',
        roomId: 'r1',
        status: 'proposed',
        step: 'done',
        progressDone: 1,
        progressTotal: 1,
        input: {
          schemaVersion: 1,
          shapeKind: 'current',
          geometry,
          photos: [{ photoId: 'a', wallId: 'w2' }],
          roomVersion: 'r',
        },
        check: { schemaVersion: 1, verdict: 'ok', photos: [], advice: [] },
        proposal: { schemaVersion: 1, items: [], openings: [], notInCatalogue: [], doorFound: false },
        catalogue: [],
        errorCode: null,
        canBuild: true,
        createdAt: '2026-12-10T10:00:00Z',
        updatedAt: '2026-12-10T10:00:00Z',
        expiresAt: '2026-12-17T10:00:00Z',
      };
      const accept = vi
        .fn()
        .mockRejectedValue(
          new ApiError(409, 'design_not_empty', 'Conflict', 'The current state already has furniture.', {}),
        );
      const fixture = create(
        { getProject: vi.fn().mockResolvedValue(project({ type })) },
        {
          list: vi.fn().mockResolvedValue([{ id: 'j1', status: 'proposed' }]),
          get: vi.fn().mockResolvedValue(job),
          capabilities: vi.fn().mockResolvedValue({ enabled: true, maxPhotos: 30 }),
          accept,
        },
      );
      return { fixture, accept };
    };

    for (const type of ['house', 'room'] as const) {
      const { fixture, accept } = reviewed(type);
      await settle(fixture);
      const root = fixture.nativeElement as HTMLElement;
      buttonByText(root, 'Save and open in 3D').click();
      await settle(fixture);
      expect(accept).toHaveBeenCalledOnce();
      expect(buttonByText(root, 'Replace furniture')).toBeTruthy();
      const offersNew = [...root.querySelectorAll('button')].some(
        (b) => b.textContent?.trim() === 'New design',
      );
      expect(offersNew).toBe(type === 'room');
      if (type === 'house') expect(root.textContent).toContain('made in the house editor');
      TestBed.resetTestingModule();
    }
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

describe('Room wizard page', () => {
  const result = {
    name: 'Guest bedroom',
    roomType: 'bedroom' as const,
    geometry: { schemaVersion: 1 } as never,
    scene: { schemaVersion: 1, items: [] } as never,
  };

  it('makes a single-room project with the furnished room in one request and opens the planner', async () => {
    const createProject = vi.fn().mockResolvedValue(project({ id: 'p5', type: 'room' }));
    const listRooms = vi.fn().mockResolvedValue([room('r5', { currentDesignId: 'd5' })]);
    const { navigate } = setup({
      createProject,
      listRooms,
      listWholeCatalogue: vi.fn().mockResolvedValue([]),
    });
    const { RoomWizardPage } = await import('./room-wizard-page');
    const fixture = TestBed.createComponent(RoomWizardPage);
    const page = fixture.componentInstance as unknown as { save: (r: typeof result) => Promise<void> };
    await page.save(result);

    expect(createProject).toHaveBeenCalledWith({
      name: 'Guest bedroom',
      type: 'room',
      description: null,
      templateId: null,
      room: { name: 'Bedroom', geometry: result.geometry, scene: result.scene },
    });
    expect(navigate).toHaveBeenCalledWith(['/app/designs', 'd5']);
  });

  it("adds the room to the house it was opened from, and shows the server's reason when refused", async () => {
    const createRoom = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(400, null, 'Invalid', null, { scene: ['Unknown catalogue item.'] }))
      .mockResolvedValue(room('r6', { currentDesignId: 'd6' }));
    const { navigate } = setup({ createRoom, listWholeCatalogue: vi.fn().mockResolvedValue([]) });
    const { RoomWizardPage } = await import('./room-wizard-page');
    const fixture = TestBed.createComponent(RoomWizardPage);
    fixture.componentRef.setInput('id', 'p1');
    const page = fixture.componentInstance as unknown as {
      save: (r: typeof result) => Promise<void>;
      error: () => string | null;
    };
    await page.save(result);
    expect(page.error()).toBe('Unknown catalogue item.');
    expect(navigate).not.toHaveBeenCalled();

    await page.save(result);
    expect(createRoom).toHaveBeenLastCalledWith('p1', {
      name: 'Guest bedroom',
      floorLevel: 0,
      templateId: null,
      geometry: result.geometry,
      scene: result.scene,
    });
    expect(navigate).toHaveBeenCalledWith(['/app/designs', 'd6']);
  });
});

describe('Floor plan page', () => {
  async function create(api: ApiStub, consentVersion: number | null = PHOTO_NOTICE_VERSION) {
    const result = setup(api, consentVersion, { recordPhotoConsent: vi.fn().mockResolvedValue({}) });
    const { PlanTracePage } = await import('./plan-trace-page');
    const fixture = TestBed.createComponent(PlanTracePage);
    fixture.componentRef.setInput('id', 'p1');
    fixture.componentRef.setInput('planId', 'new');
    return { fixture, ...result };
  }

  function pick(root: HTMLElement, file: File) {
    const input = root.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
  }

  it('explains that PDFs need saving as an image, and sends nothing', async () => {
    const uploadFloorPlan = vi.fn();
    const { fixture } = await create({ listFloorPlans: vi.fn().mockResolvedValue([]), uploadFloorPlan });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('input[type="file"]')?.getAttribute('accept')).not.toContain('pdf');

    pick(root, new File(['%PDF-1.7'], 'plan.pdf', { type: 'application/pdf' }));
    await settle(fixture);
    expect(root.textContent).toContain('PDFs can’t be traced yet');
    expect(uploadFloorPlan).not.toHaveBeenCalled();
  });

  it('asks for consent with the floor-plan wording first, then uploads and opens the plan', async () => {
    const uploadFloorPlan = vi.fn().mockResolvedValue({ id: 'fp9' });
    const { fixture, navigate } = await create(
      { listFloorPlans: vi.fn().mockResolvedValue([]), uploadFloorPlan },
      null,
    );
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    pick(root, new File(['x'], 'plan.png', { type: 'image/png' }));
    await settle(fixture);
    const consent = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    expect(consent.textContent).toContain('Before you add a floor plan');
    expect(uploadFloorPlan).not.toHaveBeenCalled();
    buttonByText(consent, 'I agree, add the plan').click();
    await settle(fixture);

    expect(uploadFloorPlan).toHaveBeenCalledWith('p1', expect.any(File), 'plan.png');
    expect(navigate).toHaveBeenCalledWith(['/app/projects', 'p1', 'plans', 'fp9'], { replaceUrl: true });
  });

  it('asks for consent with the plan-reading wording when Find rooms needs it (ADR-156)', async () => {
    const { fixture } = await create({ listFloorPlans: vi.fn().mockResolvedValue([]) }, 3);
    const recordPhotoConsent = TestBed.inject(AccountService).recordPhotoConsent;
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const asking = (
      fixture.componentInstance as unknown as { askReadConsent: () => Promise<boolean> }
    ).askReadConsent();
    await settle(fixture);
    const consent = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    expect(consent.textContent).toContain('Before we read your plan');
    expect(consent.textContent).toContain('our own server reads the plan to suggest rooms');
    buttonByText(consent, 'I agree, find rooms').click();
    expect(await asking).toBe(true);
    expect(recordPhotoConsent).toHaveBeenCalledWith(PHOTO_NOTICE_VERSION);
  });

  it('lists plans uploaded before to carry on tracing, and deletes one after confirmation', async () => {
    const listFloorPlans = vi.fn().mockResolvedValue([
      {
        id: 'fp1',
        originalFileName: 'ground.png',
        thumbnailUrl: '/media/t',
        uploadedAt: '2026-12-17T10:00:00Z',
        draft: { schemaVersion: 1, rooms: [{ id: 'r1' }, { id: 'r2' }] },
      },
    ]);
    const deleteFloorPlan = vi.fn().mockResolvedValue(undefined);
    const { fixture } = await create({ listFloorPlans, deleteFloorPlan });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('ground.png');
    expect(root.textContent).toContain('2 rooms traced');
    expect(root.querySelector('.plans a')?.getAttribute('href')).toBe('/app/projects/p1/plans/fp1');

    buttonByText(root.querySelector('.plans') as HTMLElement, 'Delete').click();
    await settle(fixture);
    buttonByText(root, 'Delete plan').click();
    await settle(fixture);
    expect(deleteFloorPlan).toHaveBeenCalledWith('fp1');
    expect(root.querySelector('.plans')).toBeNull();
  });
});
