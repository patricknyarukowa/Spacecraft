import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AdminApi } from '@spacecraft/admin/state';
import { buildGeometry } from '@spacecraft/planner/engine';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import type {
  AdminUserSummary,
  CatalogueItemResponse,
  RoomTemplateResponse,
} from '@spacecraft/shared/models';
import { dayBoundary, formatDetails } from './audit-log';
import { AdminCatalogueEdit } from './catalogue-edit';
import { formatBytes, formatSize } from './catalogue-list';
import { AdminTemplateEdit } from './template-edit';
import { AdminUsers } from './users';

type ApiStub = Partial<Record<keyof AdminApi, ReturnType<typeof vi.fn>>>;

const ME = '0193a4f0-0000-7000-8000-00000000000a';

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

function page<T>(items: T[]) {
  return { items, page: 1, pageSize: 25, totalCount: items.length };
}

function setup(api: ApiStub) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '**', children: [] }]),
      { provide: AdminApi, useValue: { mediaUrl: (p: string | null) => p, ...api } },
      { provide: AuthService, useValue: { user: signal({ id: ME, roles: ['Admin'] }) } },
    ],
  });
  const router = TestBed.inject(Router);
  const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  return { navigate };
}

const settle = async (fixture: { whenStable: () => Promise<unknown> }) => {
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
};

function buttonByText(root: HTMLElement, text: string, scope: ParentNode = root): HTMLButtonElement {
  const button = [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!button) {
    throw new Error(`No button "${text}"`);
  }
  return button as HTMLButtonElement;
}

function type(input: HTMLInputElement | HTMLSelectElement, value: string, event = 'input') {
  input.value = value;
  input.dispatchEvent(new Event(event));
  input.dispatchEvent(new Event('blur'));
}

describe('AdminUsers', () => {
  it('lists users and offers no actions on your own account', async () => {
    setup({
      listUsers: vi.fn().mockResolvedValue(page([user({ id: ME, email: 'me@example.com' }), user()])),
    });
    const fixture = TestBed.createComponent(AdminUsers);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    const rows = [...root.querySelectorAll('tbody tr')] as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('You');
    expect(rows[0].querySelector('button')).toBeNull();
    expect(rows[1].textContent).toContain('Deactivate');
  });

  it('deactivates only after confirmation and shows the outcome', async () => {
    const deactivateUser = vi
      .fn()
      .mockResolvedValue({ user: user({ status: 'deactivated' }), activeSessions: 0 });
    setup({ listUsers: vi.fn().mockResolvedValue(page([user()])), deactivateUser });
    const fixture = TestBed.createComponent(AdminUsers);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    buttonByText(root, 'Deactivate').click();
    await settle(fixture);
    const dialog = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    expect(dialog.textContent).toContain('ada@example.com');
    expect(deactivateUser).not.toHaveBeenCalled();

    buttonByText(root, 'Deactivate', dialog).click();
    await settle(fixture);

    expect(deactivateUser).toHaveBeenCalledWith(user().id);
    expect(root.querySelector('tbody')?.textContent).toContain('Deactivated');
    expect(root.querySelector('sc-alert[data-tone="success"]')?.textContent).toContain(
      'signed out everywhere',
    );
  });

  it('offers to turn off two-step verification only where it is on, after confirmation', async () => {
    const disableTwoFactor = vi
      .fn()
      .mockResolvedValue({ user: user({ id: 'u2', twoFactorEnabled: false }), activeSessions: 0 });
    setup({
      listUsers: vi.fn().mockResolvedValue(page([user(), user({ id: 'u2', twoFactorEnabled: true })])),
      disableTwoFactor,
    });
    const fixture = TestBed.createComponent(AdminUsers);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const rows = [...root.querySelectorAll('tbody tr')] as HTMLElement[];
    expect(rows[0].textContent).not.toContain('Turn off two-step verification');

    buttonByText(root, 'Turn off two-step verification', rows[1]).click();
    await settle(fixture);
    const dialog = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    expect(dialog.textContent).toContain('lost their phone');
    buttonByText(root, 'Turn off', dialog).click();
    await settle(fixture);

    expect(disableTwoFactor).toHaveBeenCalledWith('u2');
    expect(root.querySelector('tbody')?.textContent).not.toContain('Turn off two-step verification');
    expect(root.querySelector('sc-alert[data-tone="success"]')?.textContent).toContain(
      'Two-step verification is off',
    );
  });

  it('cancelling the confirmation does nothing', async () => {
    const deactivateUser = vi.fn();
    setup({ listUsers: vi.fn().mockResolvedValue(page([user()])), deactivateUser });
    const fixture = TestBed.createComponent(AdminUsers);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    buttonByText(root, 'Deactivate').click();
    const dialog = [...root.querySelectorAll('dialog')].find((d) => d.open) as HTMLDialogElement;
    buttonByText(root, 'Cancel', dialog).click();
    await settle(fixture);

    expect(deactivateUser).not.toHaveBeenCalled();
  });

  it('sets a generated temporary password and forgets it when the dialog closes', async () => {
    const setTemporaryPassword = vi.fn().mockResolvedValue(undefined);
    const getUser = vi
      .fn()
      .mockResolvedValue({ user: user({ mustChangePassword: true }), activeSessions: 0 });
    setup({ listUsers: vi.fn().mockResolvedValue(page([user()])), setTemporaryPassword, getUser });
    const fixture = TestBed.createComponent(AdminUsers);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    buttonByText(root, 'Set temporary password').click();
    await settle(fixture);
    const dialog = root.querySelector('dialog[aria-labelledby="temporary-title"]') as HTMLDialogElement;
    const field = dialog.querySelector('input') as HTMLInputElement;
    const generated = field.value;
    expect(generated).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){4}$/);

    buttonByText(root, 'Set password', dialog).click();
    await settle(fixture);

    expect(setTemporaryPassword).toHaveBeenCalledWith(user().id, generated);
    expect(dialog.open).toBe(false);
    expect(field.value).toBe('');
    expect(root.textContent).not.toContain(generated);
    expect(root.querySelector('tbody')?.textContent).toContain('Must change password');
  });

  it('shows the policy message when the server rejects the temporary password', async () => {
    const setTemporaryPassword = vi.fn().mockRejectedValue(
      new ApiError(400, null, 'Validation failed', null, {
        temporaryPassword: ['This password has appeared in a data breach.'],
      }),
    );
    setup({ listUsers: vi.fn().mockResolvedValue(page([user()])), setTemporaryPassword });
    const fixture = TestBed.createComponent(AdminUsers);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    buttonByText(root, 'Set temporary password').click();
    await settle(fixture);
    const dialog = root.querySelector('dialog[aria-labelledby="temporary-title"]') as HTMLDialogElement;
    buttonByText(root, 'Set password', dialog).click();
    await settle(fixture);

    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('appeared in a data breach');
  });

  it('sorts by a column and reports it with aria-sort', async () => {
    const listUsers = vi.fn().mockResolvedValue(page([user()]));
    setup({ listUsers });
    const fixture = TestBed.createComponent(AdminUsers);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;

    (root.querySelector('th .sc-sort') as HTMLButtonElement).click();
    await settle(fixture);

    expect(listUsers).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'name', page: 1 }));
    expect(root.querySelector('th')?.getAttribute('aria-sort')).toBe('ascending');
  });
});

function catalogueItem(overrides: Partial<CatalogueItemResponse> = {}): CatalogueItemResponse {
  return {
    id: 'i1',
    name: 'Sofa',
    category: 'living',
    widthMm: 2000,
    depthMm: 900,
    heightMm: 800,
    elevationMm: 0,
    minScale: 0.5,
    maxScale: 2,
    variants: [{ name: 'Grey', colourHex: '#A1B2C3' }],
    licence: 'CC0-1.0',
    attribution: null,
    sourceUrl: null,
    modelUrl: null,
    modelBytes: null,
    thumbnailUrl: null,
    isActive: true,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    version: 'v1',
    ...overrides,
  };
}

describe('AdminCatalogueEdit', () => {
  async function open(api: ApiStub) {
    const { navigate } = setup({ getCatalogueItem: vi.fn().mockResolvedValue(catalogueItem()), ...api });
    const fixture = TestBed.createComponent(AdminCatalogueEdit);
    fixture.componentRef.setInput('id', 'i1');
    await settle(fixture);
    return { fixture, root: fixture.nativeElement as HTMLElement, navigate };
  }

  it('saves with the version it loaded and explains a conflicting edit', async () => {
    const updateCatalogueItem = vi
      .fn()
      .mockRejectedValue(new ApiError(412, 'precondition_failed', 'Precondition failed', null, {}));
    const { fixture, root } = await open({ updateCatalogueItem });

    root.querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle(fixture);

    expect(updateCatalogueItem).toHaveBeenCalledWith('i1', expect.objectContaining({ name: 'Sofa' }), 'v1');
    expect(root.textContent).toContain('Someone else changed this item');
    expect(buttonByText(root, 'Load the latest version')).toBeTruthy();
  });

  it('requires an attribution for CC-BY licences before calling the API', async () => {
    const updateCatalogueItem = vi.fn();
    const { fixture, root } = await open({ updateCatalogueItem });

    const licence = [...root.querySelectorAll('select')].find((s) =>
      [...s.options].some((o) => o.value === 'CC-BY-4.0'),
    ) as HTMLSelectElement;
    type(licence, 'CC-BY-4.0', 'change');
    root.querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle(fixture);

    expect(updateCatalogueItem).not.toHaveBeenCalled();
    expect(root.textContent).toContain('CC-BY licences need an attribution.');
  });

  it('maps server field errors, including variant rows, onto the form', async () => {
    const updateCatalogueItem = vi
      .fn()
      .mockRejectedValue(
        new ApiError(400, null, 'Validation failed', null, { 'Variants[0].ColourHex': ['Not a colour.'] }),
      );
    const { fixture, root } = await open({ updateCatalogueItem });

    root.querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle(fixture);

    expect(root.querySelector('.repeat-row')?.textContent).toContain('Not a colour.');
  });

  it('refuses oversized or non-GLB model files before uploading', async () => {
    const uploadCatalogueModel = vi.fn();
    const { fixture, root } = await open({ uploadCatalogueModel });
    const input = root.querySelector('input[type=file][accept^=".glb"]') as HTMLInputElement;

    Object.defineProperty(input, 'files', { value: [new File(['x'], 'sofa.obj')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle(fixture);

    expect(uploadCatalogueModel).not.toHaveBeenCalled();
    expect(root.textContent).toContain('Choose a .glb file.');
  });

  it('shows the upload problem the server reports and keeps the old version on failure', async () => {
    const uploadCatalogueModel = vi.fn().mockRejectedValue(
      new ApiError(400, 'invalid_model', 'Invalid model', null, {
        file: ['The model refers to external files.'],
      }),
    );
    const { fixture, root } = await open({ uploadCatalogueModel });
    const input = root.querySelector('input[type=file][accept^=".glb"]') as HTMLInputElement;

    Object.defineProperty(input, 'files', { value: [new File(['glTF'], 'sofa.glb')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle(fixture);

    expect(uploadCatalogueModel).toHaveBeenCalledWith('i1', expect.any(File), 'sofa.glb');
    expect(root.textContent).toContain('The model refers to external files.');
  });

  it('creates new items and moves to their page for uploads', async () => {
    const createCatalogueItem = vi.fn().mockResolvedValue(catalogueItem({ id: 'new-id' }));
    const { navigate } = setup({ createCatalogueItem });
    const fixture = TestBed.createComponent(AdminCatalogueEdit);
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const [name, width, depth, height, elevation] = [...root.querySelectorAll('input')] as HTMLInputElement[];

    type(name, 'Wall cabinet');
    type(width, '800');
    type(depth, '350');
    type(height, '700');
    expect(elevation.getAttribute('formcontrolname')).toBe('elevationMm');
    type(elevation, '1450');
    root.querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle(fixture);

    expect(createCatalogueItem).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Wall cabinet', widthMm: 800, elevationMm: 1450, variants: [] }),
    );
    expect(navigate).toHaveBeenCalledWith(
      ['/admin/catalogue', 'new-id'],
      expect.objectContaining({ replaceUrl: true }),
    );
  });
});

function template(overrides: Partial<RoomTemplateResponse> = {}): RoomTemplateResponse {
  return {
    id: 't1',
    name: 'Studio',
    description: null,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }),
    thumbnailUrl: null,
    isBuiltIn: false,
    isActive: true,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

describe('AdminTemplateEdit', () => {
  async function open(api: ApiStub, current = template()) {
    setup({ getTemplate: vi.fn().mockResolvedValue(current), ...api });
    const fixture = TestBed.createComponent(AdminTemplateEdit);
    fixture.componentRef.setInput('id', current.id);
    await settle(fixture);
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  it('opens existing shapes in the parametric editor and previews them', async () => {
    const { root } = await open({});

    expect((root.querySelector('input[type=radio][value=rectangle]') as HTMLInputElement).checked).toBe(true);
    expect(root.querySelector('svg.preview path')?.getAttribute('d')).toBe(
      // North-up: plan y is flipped for SVG (Phase 5).
      'M0 3000 L4000 3000 L4000 0 L0 0 Z',
    );
    expect(root.querySelector('svg.preview')?.getAttribute('aria-label')).toContain('4.00 m by 3.00 m');
  });

  it('flags an opening that does not fit its wall and does not save', async () => {
    const updateTemplate = vi.fn();
    const { fixture, root } = await open({ updateTemplate });

    buttonByText(root, 'Add window').click();
    await settle(fixture);
    const offset = [...root.querySelectorAll('.repeat-row input')][0] as HTMLInputElement;
    type(offset, '3500');
    await settle(fixture);
    root.querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle(fixture);

    expect(root.querySelector('.repeat-row [role=alert]')?.textContent).toContain('past the end of wall w1');
    expect(updateTemplate).not.toHaveBeenCalled();
  });

  it('saves the geometry it previews', async () => {
    const updateTemplate = vi
      .fn()
      .mockImplementation((_id: string, request: { geometry: unknown }) =>
        Promise.resolve(template({ geometry: request.geometry as RoomTemplateResponse['geometry'] })),
      );
    const { fixture, root } = await open({ updateTemplate });

    buttonByText(root, 'Add door').click();
    await settle(fixture);
    root.querySelector('form')?.dispatchEvent(new Event('submit'));
    await settle(fixture);

    const [, request] = updateTemplate.mock.calls[0];
    expect(request.geometry.walls).toHaveLength(4);
    expect(request.geometry.openings).toEqual([
      expect.objectContaining({
        id: 'o1',
        type: 'door',
        wallId: 'w1',
        sillMm: 0,
        door: { hinge: 'left', swing: 'in' },
      }),
    ]);
    expect(root.textContent).toContain('Changes saved.');
  });

  it('keeps built-in templates read-only but lets you duplicate them', async () => {
    const createTemplate = vi.fn().mockResolvedValue(template({ id: 'copy' }));
    const { fixture, root } = await open(
      { createTemplate },
      template({ isBuiltIn: true, name: 'Standard bedroom' }),
    );

    expect((root.querySelector('form fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    expect(root.textContent).not.toContain('Save changes');

    buttonByText(root, 'Duplicate').click();
    await settle(fixture);

    expect(createTemplate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Standard bedroom (copy)' }));
  });
});

describe('admin formatting helpers', () => {
  it('turns a picked day into the start and end of that local day', () => {
    const start = new Date(dayBoundary('2026-12-02', 'start') as string);
    const end = new Date(dayBoundary('2026-12-02', 'end') as string);

    expect([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours()]).toEqual([
      2026, 11, 2, 0,
    ]);
    expect([end.getDate(), end.getHours(), end.getMinutes(), end.getMilliseconds()]).toEqual([
      2, 23, 59, 999,
    ]);
    expect(dayBoundary('02/12/2026', 'start')).toBeNull();
    expect(dayBoundary('', 'end')).toBeNull();
  });

  it('pretty-prints details and tolerates non-JSON', () => {
    expect(formatDetails('{"reason":"self_action"}')).toBe('{\n  "reason": "self_action"\n}');
    expect(formatDetails('<b>not json</b>')).toBe('<b>not json</b>');
    expect(formatDetails(null)).toBe('No details recorded.');
  });

  it('formats sizes for people', () => {
    expect(formatSize({ widthMm: 2000, depthMm: 905, heightMm: 800 })).toBe('200 × 90.5 × 80 cm');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});
