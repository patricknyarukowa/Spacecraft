import { HttpEventType, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiError, UploadsInProgress, provideApiConfig } from '@spacecraft/shared/data-access';
import type { DesignSummary, PhotoResponse, ProjectResponse, RoomResponse } from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PHOTO_RULES, formatBytes, hasPhotoConsent, photoProblem } from './photo-rules';
import { ProjectDetailStore, floorLabel, groupByFloor, moveRoom } from './project-detail.store';
import { ProjectsApi, type UploadEvent } from './projects-api';
import { ProjectsStore } from './projects.store';
import { RoomDesignsStore, nextProposalName } from './room-designs.store';
import { CONSENT_REQUIRED, RoomPhotosStore } from './room-photos.store';

function designSummary(id: string, name: string, overrides: Partial<DesignSummary> = {}): DesignSummary {
  return {
    id,
    roomId: 'r1',
    name,
    isCurrentState: false,
    itemCount: 0,
    duplicatedFromId: null,
    thumbnailUrl: null,
    createdAt: `2026-12-03T10:00:0${id.length % 10}Z`,
    updatedAt: '2026-12-03T10:00:00Z',
    version: `v-${id}`,
    ...overrides,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function project(overrides: Partial<ProjectResponse> = {}): ProjectResponse {
  return {
    id: 'p1',
    name: 'Flat',
    type: 'house',
    description: null,
    roomCount: 0,
    photoCount: 0,
    coverThumbnailUrl: null,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    deletedAt: null,
    recentColours: [],
    version: 'AAAAAAAAB9E=',
    ...overrides,
  };
}

function room(id: string, floorLevel = 0, sortOrder = 0): RoomResponse {
  return {
    id,
    projectId: 'p1',
    name: `Room ${id}`,
    floorLevel,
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
        { id: 'c3', x: 3000, y: 4000 },
      ],
      walls: [
        { id: 'w1', from: 'c1', to: 'c2', thicknessMm: 100 },
        { id: 'w2', from: 'c2', to: 'c3', thicknessMm: 100 },
      ],
      openings: [],
    },
    templateId: null,
    photoCount: 0,
    designCount: 1,
    currentDesignId: 'd1',
    coverThumbnailUrl: null,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    version: 'v',
  };
}

function photo(id: string): PhotoResponse {
  return {
    id,
    roomId: 'r1',
    originalFileName: `${id}.jpg`,
    contentType: 'image/webp',
    sizeBytes: 1000,
    width: 10,
    height: 10,
    wallTag: null,
    uploadedAt: '2026-12-03T10:00:00Z',
    url: `/media/${id}?sig=x`,
    thumbnailUrl: `/media/${id}-t?sig=x`,
    urlsExpireAt: '2026-12-03T10:05:00Z',
  };
}

function file(name: string, size = 1000, type = 'image/jpeg'): File {
  const f = new File([new Uint8Array(1)], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

describe('photo rules', () => {
  it('accepts the allow-listed types and refuses others', () => {
    expect(photoProblem(file('a.jpg'))).toBeNull();
    expect(photoProblem(file('a.heic', 10, 'image/heic'))).toBeNull();
    expect(photoProblem(file('a.svg', 10, 'image/svg+xml'))).toMatch(/JPEG, PNG, WebP and HEIC/);
    expect(photoProblem(file('a.gif', 10, 'image/gif'))).not.toBeNull();
  });

  it('falls back to the extension only when the browser does not know the type', () => {
    expect(photoProblem(file('IMG_1.HEIC', 10, ''))).toBeNull();
    expect(photoProblem(file('notes.txt', 10, ''))).not.toBeNull();
    expect(photoProblem(file('fake.jpg', 10, 'text/html'))).not.toBeNull();
  });

  it('enforces the size limits', () => {
    expect(photoProblem(file('a.jpg', 0))).toBe('This file is empty.');
    expect(photoProblem(file('a.jpg', PHOTO_RULES.maxBytes))).toBeNull();
    expect(photoProblem(file('a.jpg', PHOTO_RULES.maxBytes + 1))).toMatch(/limit is 15 MB/);
  });

  it('formats sizes and reads consent', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(hasPhotoConsent({ photoConsentVersion: 4 })).toBe(true);
    expect(hasPhotoConsent({ photoConsentVersion: 3 })).toBe(false); // agreed before Find rooms was added (ADR-156)
    expect(hasPhotoConsent({ photoConsentVersion: 2 })).toBe(false); // agreed before floor plans were added (ADR-138)
    expect(hasPhotoConsent({ photoConsentVersion: 1 })).toBe(false); // agreed before analysis was added (ADR-116)
    expect(hasPhotoConsent({ photoConsentVersion: null })).toBe(false);
    expect(hasPhotoConsent({ photoConsentVersion: 0 })).toBe(false);
    expect(hasPhotoConsent(null)).toBe(false);
  });
});

describe('room ordering', () => {
  const rooms = [room('c', 1, 0), room('a', 0, 0), room('b', 0, 1), room('d', -1, 0)];

  it('groups rooms by floor in order', () => {
    const floors = groupByFloor(rooms);
    expect(floors.map((f) => f.label)).toEqual(['Basement', 'Ground floor', 'First floor']);
    expect(floors[1].rooms.map((r) => r.id)).toEqual(['a', 'b']);
    expect(floorLabel(-2)).toBe('Basement 2');
    expect(floorLabel(3)).toBe('Floor 3');
  });

  it('moves a room within its floor only', () => {
    expect(moveRoom(rooms, 'b', -1)?.map((r) => r.id)).toEqual(['d', 'b', 'a', 'c']);
    expect(moveRoom(rooms, 'a', -1)).toBeNull();
    expect(moveRoom(rooms, 'b', 1)).toBeNull();
    expect(moveRoom(rooms, 'missing', 1)).toBeNull();
  });
});

describe('projects state', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: '' }),
        ProjectsStore,
        ProjectDetailStore,
        RoomPhotosStore,
        RoomDesignsStore,
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('lists projects with only the filters that are set', async () => {
    const store = TestBed.inject(ProjectsStore);
    const loading = store.setQuery({ search: 'flat', type: null });
    const request = http.expectOne((r) => r.url === '/api/v1/projects');
    expect(request.request.params.keys().sort()).toEqual(['deleted', 'page', 'pageSize', 'search', 'sort']);
    expect(request.request.params.get('sort')).toBe('-updatedAt');
    request.flush({ items: [project()], page: 1, pageSize: 24, totalCount: 1 });
    await loading;
    expect(store.items()).toHaveLength(1);
  });

  it('offers an undo after a delete and restores', async () => {
    const store = TestBed.inject(ProjectsStore);
    const removing = store.remove({ id: 'p1', name: 'Flat' });
    http
      .expectOne({ method: 'DELETE', url: '/api/v1/projects/p1' })
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    http
      .expectOne((r) => r.url === '/api/v1/projects')
      .flush({ items: [], page: 1, pageSize: 24, totalCount: 0 });
    await removing;
    expect(store.lastDeleted()).toEqual({ id: 'p1', name: 'Flat' });

    const restoring = store.restore('p1');
    http.expectOne({ method: 'POST', url: '/api/v1/projects/p1/restore' }).flush(project());
    await settle();
    http
      .expectOne((r) => r.url === '/api/v1/projects')
      .flush({ items: [project()], page: 1, pageSize: 24, totalCount: 1 });
    expect(await restoring).not.toBeNull();
    expect(store.lastDeleted()).toBeNull();
  });

  it('sends If-Match with the last-seen version and encodes ids', async () => {
    const api = TestBed.inject(ProjectsApi);
    const updating = api.updateProject('a/b', { name: 'X', type: 'house', description: null }, 'AAAA');
    const request = http.expectOne('/api/v1/projects/a%2Fb');
    expect(request.request.headers.get('If-Match')).toBe('"AAAA"');
    request.flush(project());
    await updating;
  });

  it('saves geometry with If-Match and manages wall textures', async () => {
    const api = TestBed.inject(ProjectsApi);
    const geometry = {
      schemaVersion: 1,
      source: { provider: 'manual', providerVersion: 1 },
      ceilingHeightMm: 2500,
      corners: [],
      walls: [],
      openings: [],
    };
    const saving = api.updateGeometry('r1', geometry, 'BBBB');
    const put = http.expectOne({ method: 'PUT', url: '/api/v1/rooms/r1/geometry' });
    expect(put.request.headers.get('If-Match')).toBe('"BBBB"');
    expect(put.request.body).toBe(geometry);
    put.flush({ id: 'r1' });
    await saving;

    const listing = api.listWallTextures('r1');
    http.expectOne({ method: 'GET', url: '/api/v1/rooms/r1/wall-textures' }).flush([]);
    expect(await listing).toEqual([]);

    const corners = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const creating = api.createWallTexture('p1', { wallId: 'w1', corners });
    const post = http.expectOne({ method: 'POST', url: '/api/v1/photos/p1/wall-textures' });
    expect(post.request.body).toEqual({ wallId: 'w1', corners });
    post.flush({ id: 't1' });
    await creating;

    const deleting = api.deleteWallTexture('t1');
    http.expectOne({ method: 'DELETE', url: '/api/v1/wall-textures/t1' }).flush(null);
    await deleting;
  });

  it('creates, duplicates, renames, deletes and uploads renders for designs', async () => {
    const api = TestBed.inject(ProjectsApi);
    const creating = api.createDesign('r1', 'Proposal B');
    const create = http.expectOne({ method: 'POST', url: '/api/v1/rooms/r1/designs' });
    expect(create.request.body).toEqual({ name: 'Proposal B' });
    create.flush({ id: 'd2' });
    await creating;

    const duplicating = api.duplicateDesign('d/1', 'Proposal A');
    const duplicate = http.expectOne({ method: 'POST', url: '/api/v1/designs/d%2F1/duplicate' });
    expect(duplicate.request.body).toEqual({ name: 'Proposal A' });
    duplicate.flush({ id: 'd3' });
    await duplicating;

    const renaming = api.renameDesign('d2', 'Sage walls', 'CCCC');
    const rename = http.expectOne({ method: 'PATCH', url: '/api/v1/designs/d2' });
    expect(rename.request.headers.get('If-Match')).toBe('"CCCC"');
    expect(rename.request.body).toEqual({ name: 'Sage walls' });
    rename.flush({ id: 'd2' });
    await renaming;

    const renamingBlind = api.renameDesign('d2', 'Sage');
    const blind = http.expectOne({ method: 'PATCH', url: '/api/v1/designs/d2' });
    expect(blind.request.headers.has('If-Match')).toBe(false);
    blind.flush({ id: 'd2' });
    await renamingBlind;

    const deleting = api.deleteDesign('d2');
    http.expectOne({ method: 'DELETE', url: '/api/v1/designs/d2' }).flush(null);
    await deleting;

    const uploading = api.uploadDesignThumbnail('d3', new Blob(['x'], { type: 'image/webp' }));
    const put = http.expectOne({ method: 'PUT', url: '/api/v1/designs/d3/thumbnail' });
    const file = (put.request.body as FormData).get('file') as File;
    expect(file.name).toBe('render.webp');
    put.flush({ id: 'd3' });
    await uploading;
  });

  it('turns failures into ApiErrors', async () => {
    const api = TestBed.inject(ProjectsApi);
    const getting = api.getProject('p9');
    http
      .expectOne('/api/v1/projects/p9')
      .flush({ title: 'Not found', code: 'not_found' }, { status: 404, statusText: 'Not Found' });
    await expect(getting).rejects.toBeInstanceOf(ApiError);
  });

  it('only passes through media URLs it recognises', () => {
    const api = TestBed.inject(ProjectsApi);
    expect(api.mediaUrl('/media/users/x?sig=1')).toBe('/media/users/x?sig=1');
    expect(api.mediaUrl('https://account.blob.core.windows.net/x?sv=1')).toContain('https://');
    expect(api.mediaUrl('javascript:alert(1)')).toBeNull();
    expect(api.mediaUrl('http://evil.example/x')).toBeNull();
    expect(api.mediaUrl(null)).toBeNull();
  });

  it('loads a project, moves rooms optimistically and rolls back on failure', async () => {
    const store = TestBed.inject(ProjectDetailStore);
    const loading = store.load('p1');
    http.expectOne('/api/v1/projects/p1').flush(project({ roomCount: 2 }));
    http.expectOne('/api/v1/projects/p1/rooms').flush([room('b', 0, 1), room('a', 0, 0)]);
    await loading;
    expect(store.rooms().map((r) => r.id)).toEqual(['a', 'b']);
    expect(store.canAddRoom()).toBe(true);

    const moving = store.moveRoom('b', -1);
    expect(store.rooms().map((r) => r.id)).toEqual(['b', 'a']);
    const request = http.expectOne({ method: 'PUT', url: '/api/v1/projects/p1/rooms/order' });
    expect(request.request.body).toEqual({ roomIds: ['b', 'a'] });
    request.flush({ title: 'Conflict' }, { status: 400, statusText: 'Bad Request' });
    await moving;
    expect(store.rooms().map((r) => r.id)).toEqual(['a', 'b']);
    expect(store.error()).not.toBeNull();
  });

  it('reports a missing project as not found', async () => {
    const store = TestBed.inject(ProjectDetailStore);
    const loading = store.load('nope');
    http.expectOne('/api/v1/projects/nope').flush({}, { status: 404, statusText: 'Not Found' });
    http.expectOne('/api/v1/projects/nope/rooms').flush({}, { status: 404, statusText: 'Not Found' });
    await loading;
    expect(store.notFound()).toBe(true);
    expect(store.error()).toBeNull();
  });

  it('does not allow adding rooms to a single-room project', async () => {
    const store = TestBed.inject(ProjectDetailStore);
    const loading = store.load('p1');
    http.expectOne('/api/v1/projects/p1').flush(project({ type: 'room', roomCount: 1 }));
    http.expectOne('/api/v1/projects/p1/rooms').flush([room('a')]);
    await loading;
    expect(store.canAddRoom()).toBe(false);
  });

  async function loadedRoom(photos: PhotoResponse[] = []) {
    const store = TestBed.inject(RoomPhotosStore);
    const loading = store.load('r1');
    http.expectOne('/api/v1/rooms/r1').flush(room('r1'));
    http.expectOne('/api/v1/rooms/r1/photos').flush(photos);
    await loading;
    http.expectOne('/api/v1/projects/p1').flush(project({ name: 'Beach house' }));
    await settle();
    expect(store.projectName()).toBe('Beach house');
    return store;
  }

  it('uploads at most three photos at a time and adds each when processed', async () => {
    const store = await loadedRoom();
    store.enqueue([file('1.jpg'), file('2.jpg'), file('3.jpg'), file('4.jpg')]);

    const first = http.match({ method: 'POST', url: '/api/v1/rooms/r1/photos' });
    expect(first).toHaveLength(3);
    expect(store.pending()).toHaveLength(4);
    expect(first[0].request.body).toBeInstanceOf(FormData);
    expect((first[0].request.body as FormData).get('file')).toBeInstanceOf(File);

    first[0].event({ type: HttpEventType.UploadProgress, loaded: 50, total: 100 });
    expect(store.uploads()[0].progress).toBe(0.5);
    first[0].flush(photo('ph1'));
    expect(store.photos().map((p) => p.id)).toEqual(['ph1']);
    expect(store.uploads()[0].status).toBe('done');

    const fourth = http.expectOne({ method: 'POST', url: '/api/v1/rooms/r1/photos' });
    first[1].flush(photo('ph2'));
    first[2].flush(photo('ph3'));
    fourth.flush(photo('ph4'));
    expect(store.photos()).toHaveLength(4);
    expect(store.pending()).toHaveLength(0);
    store.clearFinished();
    expect(store.uploads()).toHaveLength(0);
  });

  it('shows pre-check failures without sending them, and respects the room limit', async () => {
    const store = await loadedRoom(
      Array.from({ length: PHOTO_RULES.maxPhotosPerRoom - 1 }, (_, i) => photo(`p${i}`)),
    );
    store.enqueue([file('bad.gif', 10, 'image/gif'), file('ok.jpg'), file('over.jpg')]);

    const sent = http.match({ method: 'POST', url: '/api/v1/rooms/r1/photos' });
    expect(sent).toHaveLength(1);
    const statuses = store.uploads().map((u) => [u.name, u.status]);
    expect(statuses).toEqual([
      ['bad.gif', 'failed'],
      ['ok.jpg', 'uploading'],
      ['over.jpg', 'failed'],
    ]);
    expect(store.canRetry(store.uploads()[0].id)).toBe(false);
    sent[0].flush(photo('last'));
    expect(store.remainingSlots()).toBe(0);
  });

  it('flags missing consent, and retries after it is given', async () => {
    const store = await loadedRoom();
    store.enqueue([file('a.jpg')]);
    http
      .expectOne({ method: 'POST', url: '/api/v1/rooms/r1/photos' })
      .flush({ title: 'Forbidden', code: CONSENT_REQUIRED }, { status: 403, statusText: 'Forbidden' });
    expect(store.consentRequired()).toBe(true);
    const id = store.uploads()[0].id;
    expect(store.canRetry(id)).toBe(true);

    store.retry();
    expect(store.consentRequired()).toBe(false);
    http.expectOne({ method: 'POST', url: '/api/v1/rooms/r1/photos' }).flush(photo('a'));
    expect(store.photos()).toHaveLength(1);
  });

  it('counts as uploading from the first file to the last, a failed or cancelled one included', async () => {
    const uploads = TestBed.inject(UploadsInProgress);
    const store = await loadedRoom();
    expect(uploads.running()).toBe(false);
    store.enqueue([file('1.jpg'), file('2.jpg'), file('3.jpg'), file('4.jpg')]);
    const sent = http.match({ method: 'POST', url: '/api/v1/rooms/r1/photos' });
    sent[0].flush(photo('a'));
    sent[1].flush({ title: 'Bad' }, { status: 400, statusText: 'Bad Request' });
    store.cancel(store.uploads()[2].id);
    expect(uploads.running()).toBe(true);
    http.expectOne({ method: 'POST', url: '/api/v1/rooms/r1/photos' }).flush(photo('d'));
    expect(uploads.running()).toBe(false);

    store.enqueue([file('5.jpg')]);
    http.expectOne({ method: 'POST', url: '/api/v1/rooms/r1/photos' });
    expect(uploads.running()).toBe(true);
    store.stopAll();
    expect(uploads.running()).toBe(false);
  });

  it('cancels an upload by aborting its request', async () => {
    const store = await loadedRoom();
    store.enqueue([file('a.jpg')]);
    const request = http.expectOne({ method: 'POST', url: '/api/v1/rooms/r1/photos' });
    store.cancel(store.uploads()[0].id);
    expect(request.cancelled).toBe(true);
    expect(store.uploads()).toHaveLength(0);
  });

  it('tags and deletes photos', async () => {
    const store = await loadedRoom([photo('a'), photo('b')]);
    const tagging = store.tag('a', 'w2');
    const tag = http.expectOne({ method: 'PATCH', url: '/api/v1/photos/a' });
    expect(tag.request.body).toEqual({ wallTag: 'w2' });
    tag.flush({ ...photo('a'), wallTag: 'w2' });
    await tagging;
    expect(store.photos()[0].wallTag).toBe('w2');
    expect(store.walls()).toEqual([
      { id: 'w1', label: 'Wall 1' },
      { id: 'w2', label: 'Wall 2' },
    ]);

    const removing = store.remove('b');
    http
      .expectOne({ method: 'DELETE', url: '/api/v1/photos/b' })
      .flush(null, { status: 204, statusText: 'No Content' });
    expect(await removing).toBe(true);
    expect(store.photos().map((p) => p.id)).toEqual(['a']);
  });

  it('emits upload progress then the stored photo', async () => {
    const api = TestBed.inject(ProjectsApi);
    const events: UploadEvent[] = [];
    api.uploadPhoto('r1', new Blob(['x']), 'x.jpg').subscribe((e) => events.push(e));
    const request = http.expectOne('/api/v1/rooms/r1/photos');
    request.event({ type: HttpEventType.UploadProgress, loaded: 1, total: 4 });
    request.flush(photo('x'));
    expect(events).toEqual([
      { kind: 'progress', progress: 0.25 },
      { kind: 'done', photo: photo('x') },
    ]);
  });

  it('lists the current state first, creates blank or copied designs, renames and deletes', async () => {
    const store = TestBed.inject(RoomDesignsStore);
    const loading = store.load('r1');
    http
      .expectOne({ method: 'GET', url: '/api/v1/rooms/r1/designs' })
      .flush([
        designSummary('d22', 'Proposal A', { createdAt: '2026-12-03T11:00:00Z' }),
        designSummary('d1', 'Current state', { isCurrentState: true, createdAt: '2026-12-03T12:00:00Z' }),
      ]);
    await loading;
    expect(store.designs().map((d) => d.name)).toEqual(['Current state', 'Proposal A']);
    expect(store.suggestedName()).toBe('Proposal B');

    const copying = store.create('Proposal B', 'd1');
    http
      .expectOne({ method: 'POST', url: '/api/v1/designs/d1/duplicate' })
      .flush(designSummary('d333', 'Proposal B', { createdAt: '2026-12-03T13:00:00Z' }));
    expect((await copying)?.id).toBe('d333');

    const blank = store.create('Empty', null);
    http
      .expectOne({ method: 'POST', url: '/api/v1/rooms/r1/designs' })
      .flush(designSummary('d4444', 'Empty', { createdAt: '2026-12-03T14:00:00Z' }));
    await blank;
    expect(store.proposals().map((d) => d.name)).toEqual(['Proposal A', 'Proposal B', 'Empty']);

    const renaming = store.rename(store.proposals()[0], 'Sage walls');
    const rename = http.expectOne({ method: 'PATCH', url: '/api/v1/designs/d22' });
    expect(rename.request.headers.get('If-Match')).toBe('"v-d22"');
    rename.flush(designSummary('d22', 'Sage walls', { createdAt: '2026-12-03T11:00:00Z' }));
    expect(await renaming).toBe(true);

    const removing = store.remove(store.proposals()[2]);
    http
      .expectOne({ method: 'DELETE', url: '/api/v1/designs/d4444' })
      .flush(null, { status: 204, statusText: 'No Content' });
    expect(await removing).toBe(true);
    expect(store.designs().map((d) => d.name)).toEqual(['Current state', 'Sage walls', 'Proposal B']);
  });

  it('explains the design limit and reloads after a rename conflict', async () => {
    const store = TestBed.inject(RoomDesignsStore);
    const loading = store.load('r1');
    http
      .expectOne('/api/v1/rooms/r1/designs')
      .flush([designSummary('d1', 'Current state', { isCurrentState: true })]);
    await loading;

    const creating = store.create('One more', null);
    http
      .expectOne('/api/v1/rooms/r1/designs')
      .flush(
        { title: 'Limit', status: 409, code: 'design_limit_reached' },
        { status: 409, statusText: 'Conflict' },
      );
    expect(await creating).toBeNull();
    expect(store.error()).toContain('at most 20 designs');

    const renaming = store.rename(store.designs()[0], 'Before');
    http
      .expectOne({ method: 'PATCH', url: '/api/v1/designs/d1' })
      .flush(
        { title: 'Stale', status: 412, code: 'stale_version' },
        { status: 412, statusText: 'Precondition Failed' },
      );
    expect(await renaming).toBe(false);
    http
      .expectOne({ method: 'GET', url: '/api/v1/rooms/r1/designs' })
      .flush([designSummary('d1', 'Renamed elsewhere', { isCurrentState: true })]);
    await settle();
    expect(store.designs()[0].name).toBe('Renamed elsewhere');
  });
});

describe('nextProposalName', () => {
  it('takes the first free letter, then numbers', () => {
    expect(nextProposalName([])).toBe('Proposal A');
    expect(nextProposalName([{ name: 'proposal a' }, { name: 'Proposal C' }])).toBe('Proposal B');
    const all = Array.from({ length: 26 }, (_, i) => ({ name: `Proposal ${String.fromCharCode(65 + i)}` }));
    expect(nextProposalName(all)).toBe('Proposal 27');
  });
});
