import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { buildGeometry } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { beforeEach, describe, expect, it } from 'vitest';
import { BuildPanel, constructionGroup } from './build-panel';

const item = (id: string, name: string, category = 'construction'): CatalogueItemResponse =>
  ({
    id,
    name,
    category,
    widthMm: 400,
    depthMm: 400,
    heightMm: 2400,
    elevationMm: 0,
    minScale: 0.5,
    maxScale: 2,
    variants: [],
    licence: 'CC0-1.0',
    attribution: null,
    sourceUrl: null,
    modelUrl: `/media/catalogue/${id}.glb`,
    modelBytes: 1000,
    thumbnailUrl: `/media/catalogue/${id}.webp`,
    isActive: true,
    createdAt: '2026-12-17T10:00:00Z',
    updatedAt: '2026-12-17T10:00:00Z',
    version: 'v1',
  }) as CatalogueItemResponse;

const ITEMS = [
  item('col', 'Round column'),
  item('fire', 'Fireplace'),
  item('stove', 'Wood stove'),
  item('screen', 'Folding screen'),
  item('box', 'Box'),
  item('sofa', 'Sofa', 'living'),
];

describe('BuildPanel (ADR-134)', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
  });

  async function panel() {
    const fixture = TestBed.createComponent(BuildPanel);
    fixture.componentRef.setInput(
      'geometry',
      buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }),
    );
    fixture.componentRef.setInput('items', ITEMS);
    document.body.appendChild(fixture.nativeElement);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const labels = (selector: string) =>
      [...el.querySelectorAll(selector)].map((n) => n.textContent?.replace(/\s+/g, ' ').trim());
    return { fixture, el, labels };
  }

  it('groups construction items by name, with anything else under Forms', () => {
    expect(
      ['Round column', 'Square pillar', 'Fireplace', 'Wood stove', 'Folding screen', 'Cone'].map((name) =>
        constructionGroup({ name }),
      ),
    ).toEqual(['columns', 'columns', 'fireplaces', 'fireplaces', 'partitions', 'forms']);
  });

  it('shows Create room and Construction as tiles in groups that fold', async () => {
    const { fixture, el, labels } = await panel();
    expect(labels('.group')).toEqual(['Create room', 'Construction']);
    expect(labels('#sc-build-create-tiles .label')).toEqual([
      'Size and shape',
      'Draw walls',
      'Room wizard',
      'Add a wall',
    ]);
    let wizard = 0;
    fixture.componentInstance.wizard.subscribe(() => wizard++);
    el.querySelector<HTMLButtonElement>('[data-tile="wizard"]')?.click();
    expect(wizard).toBe(1);
    expect(labels('#sc-build-construction-tiles .label')).toEqual([
      'Doors',
      'Windows',
      'Archways',
      'Columns',
      'Fireplaces and stoves',
      'Partitions',
      'Forms',
    ]);
    // A construction group is pictured by its first item.
    expect(el.querySelector('[data-page="columns"] img')?.getAttribute('src')).toBe(
      '/media/catalogue/col.webp',
    );

    const construction = el.querySelector<HTMLButtonElement>('#sc-build-construction');
    construction?.click();
    await fixture.whenStable();
    expect(construction?.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('#sc-build-construction-tiles')).toBeNull();
    fixture.destroy();
  });

  it('opens a page with its heading focused, and goes back to its tile', async () => {
    const { fixture, el, labels } = await panel();
    el.querySelector<HTMLButtonElement>('[data-page="fireplaces"]')?.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.page()).toBe('fireplaces');
    expect(document.activeElement?.id).toBe('sc-build-page');
    expect(document.activeElement?.textContent).toBe('Fireplaces and stoves');
    expect(labels('sc-catalogue-grid .name')).toEqual(['Add Fireplace', 'Add Wood stove']);

    el.querySelector<HTMLButtonElement>('.back')?.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.page()).toBeNull();
    expect(document.activeElement?.getAttribute('data-page')).toBe('fireplaces');

    // Doors only on the Doors page; a door pressed there is offered to the planner.
    const chosen: unknown[] = [];
    fixture.componentInstance.opening.subscribe((c) => chosen.push(c));
    el.querySelector<HTMLButtonElement>('[data-page="doors"]')?.click();
    await fixture.whenStable();
    expect(labels('sc-opening-gallery .gallery li')).toEqual([
      expect.stringMatching(/^Door/),
      expect.stringMatching(/^Double door/),
      expect.stringMatching(/^Sliding door/),
      expect.stringMatching(/^Entry door/),
      expect.stringMatching(/^Garage door/),
    ]);
    el.querySelector<HTMLButtonElement>('sc-opening-gallery button')?.click();
    expect(chosen).toEqual([{ type: 'door', style: 'single' }]);
    fixture.destroy();
  });

  it('says where a door goes, and opens Size and shape when the planner asks', async () => {
    const { fixture, el } = await panel();
    fixture.componentRef.setInput('selectedWall', 'wall 2');
    fixture.componentRef.setInput('page', 'windows');
    await fixture.whenStable();
    expect(el.textContent).toContain('Press one to add it to wall 2.');
    fixture.componentRef.setInput('page', 'room');
    await fixture.whenStable();
    expect(el.querySelector('sc-room-panel')).not.toBeNull();
    fixture.destroy();
  });
});
