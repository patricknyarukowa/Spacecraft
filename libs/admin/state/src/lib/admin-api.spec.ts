import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ApiError, provideApiConfig } from '@spacecraft/shared/data-access';
import type { AdminUserSummary, CatalogueItemRequest } from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toParams } from '@spacecraft/shared/data-access';
import { AdminApi, requiresAttribution } from './admin-api';
import { AdminUsersStore } from './admin-users.store';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function user(overrides: Partial<AdminUserSummary> = {}): AdminUserSummary {
  return {
    id: '0193a4f0-0000-7000-8000-000000000001',
    email: 'ada@example.com',
    displayName: 'Ada',
    roles: ['User'],
    status: 'active',
    emailConfirmed: true,
    mustChangePassword: false,
    isLockedOut: false,
    createdAt: '2026-12-01T10:00:00Z',
    lastLoginAt: null,
    twoFactorEnabled: false,
    ...overrides,
  };
}

const item: CatalogueItemRequest = {
  name: 'Sofa',
  category: 'living',
  widthMm: 2000,
  depthMm: 900,
  heightMm: 800,
  minScale: 0.5,
  maxScale: 2,
  variants: [],
  licence: 'CC0-1.0',
  attribution: null,
  sourceUrl: null,
};

describe('AdminApi', () => {
  let http: HttpTestingController;
  let api: AdminApi;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideApiConfig({ baseUrl: '' })],
    });
    http = TestBed.inject(HttpTestingController);
    api = TestBed.inject(AdminApi);
  });

  afterEach(() => http.verify());

  it('sends only the filters that are set', async () => {
    const result = api.listUsers({ search: 'ada', status: null, role: '', sort: '-email', page: 2 });

    const request = http.expectOne((r) => r.url === '/api/v1/admin/users');
    expect(request.request.params.keys()).toEqual(['search', 'sort', 'page']);
    expect(request.request.params.get('sort')).toBe('-email');
    request.flush({ items: [], page: 2, pageSize: 25, totalCount: 0 });
    await expect(result).resolves.toMatchObject({ page: 2 });
  });

  it('escapes ids in paths', async () => {
    const result = api.getUser('../users?x=1');

    http.expectOne('/api/v1/admin/users/..%2Fusers%3Fx%3D1').flush({});
    await result;
  });

  it('sends the temporary password in the body only', async () => {
    const result = api.setTemporaryPassword('u1', 'k7Qm-x9Ta-Pe4r-HuN3-c8Vw');

    const request = http.expectOne('/api/v1/admin/users/u1/temporary-password');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ temporaryPassword: 'k7Qm-x9Ta-Pe4r-HuN3-c8Vw' });
    expect(request.request.urlWithParams).not.toContain('k7Qm');
    request.flush(null, { status: 204, statusText: 'No Content' });
    await result;
  });

  it('guards catalogue updates with If-Match and reports a stale version', async () => {
    const result = api.updateCatalogueItem('i1', item, 'AAAAAAAAB9E=');

    const request = http.expectOne('/api/v1/admin/catalogue/items/i1');
    expect(request.request.method).toBe('PUT');
    expect(request.request.headers.get('If-Match')).toBe('"AAAAAAAAB9E="');
    request.flush(
      { title: 'Precondition failed', status: 412 },
      { status: 412, statusText: 'Precondition Failed' },
    );

    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(412);
  });

  it('uploads files as multipart form data in the "file" field', async () => {
    const blob = new Blob([new Uint8Array([0x67, 0x6c, 0x54, 0x46])], { type: 'model/gltf-binary' });
    const result = api.uploadCatalogueModel('i1', blob, 'sofa.glb');

    const request = http.expectOne('/api/v1/admin/catalogue/items/i1/model');
    expect(request.request.method).toBe('PUT');
    const form = request.request.body as FormData;
    expect((form.get('file') as File).name).toBe('sofa.glb');
    request.flush({});
    await result;
  });

  it('turns field validation problems into ApiError field errors', async () => {
    const result = api.createTemplate({ name: '', description: null, geometry: {} as never });

    http
      .expectOne('/api/v1/admin/room-templates')
      .flush(
        { title: 'Validation failed', status: 400, errors: { geometry: ['Walls must not cross.'] } },
        { status: 400, statusText: 'Bad Request' },
      );

    const error = (await result.catch((e: unknown) => e)) as ApiError;
    expect(error.fieldError('geometry')).toBe('Walls must not cross.');
  });

  it('only accepts server-relative media paths', () => {
    expect(api.mediaUrl('/media/catalogue/x/thumb-a.webp')).toBe('/media/catalogue/x/thumb-a.webp');
    expect(api.mediaUrl('https://evil.example/x.webp')).toBeNull();
    expect(api.mediaUrl('javascript:alert(1)')).toBeNull();
    expect(api.mediaUrl(null)).toBeNull();
  });

  it('knows which licences need attribution', () => {
    expect(requiresAttribution('CC-BY-4.0')).toBe(true);
    expect(requiresAttribution('CC0-1.0')).toBe(false);
    expect(toParams({ a: 0, b: false, c: undefined }).keys()).toEqual(['a', 'b']);
  });
});

describe('AdminUsersStore', () => {
  let http: HttpTestingController;
  let store: InstanceType<typeof AdminUsersStore>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: '' }),
        AdminUsersStore,
      ],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(AdminUsersStore);
  });

  afterEach(() => http.verify());

  it('shows only the latest search when responses arrive out of order', async () => {
    const first = store.setQuery({ search: 'a' });
    const second = store.setQuery({ search: 'ad' });
    const [older, newer] = http.match((r) => r.url === '/api/v1/admin/users');

    newer.flush({ items: [user({ displayName: 'Ada' })], page: 1, pageSize: 25, totalCount: 1 });
    older.flush({ items: [user({ displayName: 'Alan' }), user()], page: 1, pageSize: 25, totalCount: 2 });
    await Promise.all([first, second]);

    expect(store.items().map((u) => u.displayName)).toEqual(['Ada']);
    expect(store.total()).toBe(1);
    expect(store.query().search).toBe('ad');
  });

  it('returns to page 1 when a filter changes', async () => {
    const paging = store.goToPage(3);
    http
      .expectOne((r) => r.params.get('page') === '3')
      .flush({ items: [], page: 3, pageSize: 25, totalCount: 80 });
    await paging;

    const filtering = store.setQuery({ status: 'deactivated' });
    const request = http.expectOne((r) => r.url === '/api/v1/admin/users');
    expect(request.request.params.get('page')).toBe('1');
    expect(request.request.params.get('status')).toBe('deactivated');
    request.flush({ items: [], page: 1, pageSize: 25, totalCount: 0 });
    await filtering;
  });

  it('swaps in the updated row after a deactivation and clears the busy marker', async () => {
    const loading = store.load();
    http
      .expectOne((r) => r.url === '/api/v1/admin/users')
      .flush({ items: [user()], page: 1, pageSize: 25, totalCount: 1 });
    await loading;

    const acting = store.deactivate(user().id);
    expect(store.busyUserId()).toBe(user().id);
    http.expectOne(`/api/v1/admin/users/${user().id}/deactivate`).flush({
      user: user({ status: 'deactivated' }),
      activeSessions: 0,
      photoConsentVersion: null,
      photoConsentAt: null,
    });
    await acting;

    expect(store.items()[0].status).toBe('deactivated');
    expect(store.busyUserId()).toBeNull();
  });

  it('keeps the row as it is after a reset email, whose 202 body is only a message', async () => {
    const loading = store.load();
    http
      .expectOne((r) => r.url === '/api/v1/admin/users')
      .flush({ items: [user()], page: 1, pageSize: 25, totalCount: 1 });
    await loading;

    const acting = store.sendPasswordReset(user().id);
    http
      .expectOne(`/api/v1/admin/users/${user().id}/password-reset-email`)
      .flush(
        { message: 'If the account can receive email, a reset link is on its way.' },
        { status: 202, statusText: 'Accepted' },
      );
    await acting;

    expect(store.items()).toEqual([user()]);
    expect(store.busyUserId()).toBeNull();
  });

  it('reports failures to the caller and keeps the row unchanged', async () => {
    const loading = store.load();
    http
      .expectOne((r) => r.url === '/api/v1/admin/users')
      .flush({ items: [user()], page: 1, pageSize: 25, totalCount: 1 });
    await loading;

    const acting = store.deactivate(user().id);
    http
      .expectOne(`/api/v1/admin/users/${user().id}/deactivate`)
      .flush({ title: 'Conflict', status: 409, code: 'last_admin' }, { status: 409, statusText: 'Conflict' });

    await expect(acting).rejects.toMatchObject({ code: 'last_admin' });
    expect(store.items()[0].status).toBe('active');
    expect(store.busyUserId()).toBeNull();
  });

  it('reloads the user after setting a temporary password so the forced change shows', async () => {
    const loading = store.load();
    http
      .expectOne((r) => r.url === '/api/v1/admin/users')
      .flush({ items: [user()], page: 1, pageSize: 25, totalCount: 1 });
    await loading;

    const acting = store.setTemporaryPassword(user().id, 'k7Qm-x9Ta-Pe4r-HuN3-c8Vw');
    http
      .expectOne(`/api/v1/admin/users/${user().id}/temporary-password`)
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    http.expectOne(`/api/v1/admin/users/${user().id}`).flush({
      user: user({ mustChangePassword: true }),
      activeSessions: 0,
      photoConsentVersion: null,
      photoConsentAt: null,
    });
    await acting;

    expect(store.items()[0].mustChangePassword).toBe(true);
  });

  it('exposes load errors as a message', async () => {
    const loading = store.load();
    http
      .expectOne((r) => r.url === '/api/v1/admin/users')
      .flush(null, { status: 500, statusText: 'Server Error' });
    await loading;

    expect(store.error()).toContain('Something went wrong');
    expect(store.loading()).toBe(false);
  });
});
