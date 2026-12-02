import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Pagination } from './pagination';

@Component({
  imports: [Pagination],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<sc-pagination
    [page]="page()"
    [pageSize]="25"
    [total]="total()"
    (pageChange)="changes.push($event); page.set($event)"
  />`,
})
class Host {
  readonly page = signal(1);
  readonly total = signal(60);
  readonly changes: number[] = [];
}

async function render(total = 60) {
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.total.set(total);
  await fixture.whenStable();
  const root = fixture.nativeElement as HTMLElement;
  const buttons = () => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
  return { fixture, root, buttons };
}

describe('Pagination', () => {
  it('summarises the visible range in a live region', async () => {
    const { root } = await render();
    const summary = root.querySelector('[aria-live="polite"]') as HTMLElement;

    expect(summary.textContent).toContain('Showing 1–25 of 60');
    expect(root.querySelector('nav')?.getAttribute('aria-label')).toBe('Pagination');
  });

  it('pages forward and back within bounds', async () => {
    const { fixture, root, buttons } = await render();
    const [previous, next] = buttons();
    expect(previous.disabled).toBe(true);

    next.click();
    await fixture.whenStable();
    next.click();
    await fixture.whenStable();

    expect(fixture.componentInstance.changes).toEqual([2, 3]);
    expect(root.textContent).toContain('Showing 51–60 of 60');
    expect(buttons()[1].disabled).toBe(true);
  });

  it('hides the controls when everything fits on one page', async () => {
    const { root, buttons } = await render(0);

    expect(root.textContent).toContain('No results');
    expect(buttons()).toHaveLength(0);
  });
});
