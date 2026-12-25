import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  SEED_ITEMS,
  seedCatalogue,
  validateGeometry,
  validateScene,
  wizardDesign,
} from '@spacecraft/planner/engine';
import { By } from '@angular/platform-browser';
import { ProjectsApi } from '@spacecraft/projects/state';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DesignView3d } from './design-view-3d';
import { RoomWizard, type WizardResult } from './room-wizard';

// jsdom has no WebGL: the preview must fall back without taking the wizard down.
vi.mock('@spacecraft/planner/three', () => ({
  PlannerView: class {
    constructor() {
      throw new Error('WebGL is not available');
    }
  },
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The seeded catalogue as the API returns it. */
const LIVE: CatalogueItemResponse[] = Object.values(SEED_ITEMS).map(
  (s) =>
    ({
      ...s,
      category: 'living',
      variants: s.variants.map((name) => ({ name, colour: '#808080' })),
      licence: 'CC0-1.0',
      attribution: null,
      sourceUrl: null,
      modelUrl: null,
      modelBytes: null,
      thumbnailUrl: null,
      isActive: true,
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z',
      version: 'v1',
    }) as unknown as CatalogueItemResponse,
);

describe('RoomWizard (PLAN 19.2, ADR-137)', () => {
  let listWholeCatalogue: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    listWholeCatalogue = vi.fn(async () => LIVE);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: ProjectsApi, useValue: { listWholeCatalogue, mediaUrl: (p: string) => p } },
      ],
    });
  });

  async function wizard(purpose: 'project' | 'room' | 'replace' = 'project') {
    const fixture = TestBed.createComponent(RoomWizard);
    fixture.componentRef.setInput('purpose', purpose);
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const c = fixture.componentInstance;
    const results: WizardResult[] = [];
    c.finished.subscribe((r) => results.push(r));
    const button = (text: string) =>
      [...el.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text)) as
        HTMLButtonElement | undefined;
    const click = async (text: string) => {
      const b = button(text);
      expect(b, `button "${text}"`).toBeTruthy();
      b?.click();
      await fixture.whenStable();
      await settle();
    };
    const title = () => el.querySelector('h2')?.textContent?.trim();
    return { fixture, el, c, results, button, click, title };
  }

  it('turns the preview with its buttons and the arrow keys, and never drags the furniture (ADR-158)', async () => {
    const { fixture, el } = await wizard();
    const view = fixture.debugElement.query(By.directive(DesignView3d)).componentInstance as DesignView3d;
    expect(view.lookOnly()).toBe(true);
    const turn = vi.spyOn(view, 'turnBy');
    el.querySelector<HTMLButtonElement>('[aria-label="Turn left"]')?.click();
    el.querySelector<HTMLButtonElement>('[aria-label="Turn right"]')?.click();
    el.querySelector('sc-design-view-3d [tabindex="0"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    expect(turn.mock.calls).toEqual([[-45], [45], [15]]);
  });

  it('walks through the five steps and can go back to any it has seen', async () => {
    const { el, click, title } = await wizard();

    expect(title()).toBe('Room type');
    const stepButtons = () => [...el.querySelectorAll<HTMLButtonElement>('.progress button')];
    expect(stepButtons().map((b) => b.disabled)).toEqual([false, true, true, true, true]);

    for (const next of ['Shape and size', 'Door and windows', 'Look', 'Furniture']) {
      await click('Next');
      expect(title()).toBe(next);
      expect(document.activeElement?.textContent?.trim()).toBe(next);
    }
    expect(stepButtons().every((b) => !b.disabled)).toBe(true);

    stepButtons()[1].click();
    await settle();
    expect(title()).toBe('Shape and size');
    await click('Back');
    expect(title()).toBe('Room type');
    expect(el.querySelector('[aria-current="step"]')?.textContent).toContain('Room type');
  });

  it('starts with a door near a corner of wall 1 and a window opposite, and resets them for a new shape', async () => {
    const { c } = await wizard();

    expect(c.doorWallId()).toBe('w1');
    expect(c.doorAt()).toBe('start');
    expect(c.windowWallIds()).toEqual(['w3']);
    const openings = c.result().geometry.openings;
    expect(openings.map((o) => o.type).sort()).toEqual(['door', 'window']);
    expect(openings.find((o) => o.type === 'door')?.wallId).toBe('w1');

    c.windowWallIds.set(['w2', 'w4']);
    (c as unknown as { setShape(s: string): void }).setShape('l');
    expect(c.doorWallId()).toBe('w1');
    expect(c.windowWallIds()).toHaveLength(1);
    expect(c.result().geometry.walls).toHaveLength(6);
    expect(validateGeometry(c.result().geometry)).toEqual([]);
  });

  it('furnishes with the live catalogue, the same way for the same seed, and differently on request', async () => {
    const { c, el, click } = await wizard();
    expect(listWholeCatalogue).toHaveBeenCalledOnce();

    const expected = wizardDesign({
      roomType: 'bedroom',
      geometry: c.result().geometry,
      lookId: 'light',
      level: 'essentials',
      seed: 1,
      catalogue: seedCatalogue(),
    });
    expect(c.design().scene).toEqual(expected.scene);
    expect(c.design().scene.items.length).toBeGreaterThan(0);

    for (let i = 0; i < 4; i++) await click('Next');
    c.level.set('full');
    await settle();
    const before = JSON.stringify(c.design().scene.items);
    let changed = false;
    for (let i = 0; i < 5 && !changed; i++) {
      await click('Try another layout');
      changed = JSON.stringify(c.design().scene.items) !== before;
    }
    expect(c.seed()).toBeGreaterThan(1);
    expect(changed).toBe(true);
    expect(el.querySelector('[data-testid="wizard-summary"]')?.textContent).toMatch(/pieces of furniture/);
  });

  it('says which pieces it left out of a small room', async () => {
    const { c, el } = await wizard();
    c.roomType.set('living');
    c.widthMm.set(2400);
    c.lengthMm.set(3000);
    c.level.set('full');
    await settle();

    expect(c.design().leftOut.length).toBeGreaterThan(0);
    expect(el.querySelector('[data-testid="wizard-summary"]')?.textContent).toContain(
      'Left out, as there is no room',
    );
  });

  it('will not go on with a size out of range', async () => {
    const { c, click, button } = await wizard();
    await click('Next');
    c.widthMm.set(1000);
    await settle();

    expect(button('Next')?.disabled).toBe(true);
    expect(c.result().problems[0]).toMatch(/width must be between/);
  });

  it('hands over a valid room and design, named after the room type unless renamed', async () => {
    const { c, el, click, results } = await wizard('room');
    c.roomType.set('office');
    for (let i = 0; i < 4; i++) await click('Next');

    const nameInput = el.querySelector<HTMLInputElement>('input[type="text"]:not([inputmode])');
    expect(nameInput?.value).toBe('Office');
    expect(el.textContent).toContain('Room name');
    await click('Add room');

    expect(results).toHaveLength(1);
    const [result] = results;
    expect(result.name).toBe('Office');
    expect(result.roomType).toBe('office');
    expect(validateGeometry(result.geometry)).toEqual([]);
    const bounds = seedCatalogue();
    expect(validateScene(result.scene, (id) => bounds(id))).toEqual([]);

    if (nameInput) {
      nameInput.value = '  ';
      nameInput.dispatchEvent(new Event('input'));
    }
    await settle();
    expect(el.textContent).toContain('Give it a name.');
    await click('Add room');
    expect(results).toHaveLength(1);
  });

  it('still works when the catalogue cannot be loaded', async () => {
    listWholeCatalogue.mockRejectedValueOnce(new Error('offline'));
    const { c, el } = await wizard();

    expect(c.design().scene.items.length).toBeGreaterThan(0);
    expect(el.textContent).not.toContain('Loading the furniture');
  });

  it('names the button after what it will do', async () => {
    const project = await wizard('project');
    for (let i = 0; i < 4; i++) await project.click('Next');
    expect(project.button('Create project')).toBeTruthy();
    expect(project.el.textContent).toContain('Project name');
    project.fixture.destroy();

    const replace = await wizard('replace');
    for (let i = 0; i < 4; i++) await replace.click('Next');
    expect(replace.button('Use this room')).toBeTruthy();
  });
});
