import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

const project: PathStep = { kind: 'project', label: 'Beach house', link: ['/project'] };

@Component({
  selector: 'sc-path-test-page',
  imports: [PathBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<sc-path-bar [steps]="steps()" />`,
})
class Page {
  /** Route data. */
  readonly steps = input.required<PathStep[]>();
}

@Component({
  selector: 'sc-path-test-dashboard',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Dashboard {}

/** A component of its own per page, as in the app: the router reuses a component between routes that share it. */
@Component({
  selector: 'sc-path-test-editor',
  imports: [PathBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<sc-path-bar [steps]="steps()" />`,
})
class Editor {
  readonly steps = input.required<PathStep[]>();
}

describe('PathBar', () => {
  async function start() {
    const page = (path: string, component: typeof Page | typeof Editor, steps: PathStep[]) => ({
      path,
      component,
      data: { steps: [PROJECTS_STEP, ...steps] },
    });
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { path: 'app/projects', component: Dashboard },
            page('loading', Page, []),
            page('project', Page, [{ kind: 'project', label: 'Beach house' }]),
            page('house', Editor, [project, { kind: 'version', label: 'Proposal A' }]),
            page('compare', Page, [
              { ...project, queryParams: { version: 'v2' } },
              { kind: 'compare', label: 'Compare versions' },
            ]),
          ],
          withComponentInputBinding(),
        ),
      ],
    });
    const harness = await RouterTestingHarness.create();
    return async (url: string) => {
      await harness.navigateByUrl(url);
      harness.detectChanges();
      return harness.routeNativeElement as HTMLElement;
    };
  }

  const steps = (root: HTMLElement) => [...root.querySelectorAll('li')];
  const added = (root: HTMLElement) =>
    steps(root)
      .filter((li) => li.classList.contains('step--new'))
      .map((li) => li.textContent?.trim());

  it('is a breadcrumb: an ordered list of links that ends with the current page', async () => {
    const go = await start();
    const root = await go('/house');

    expect(root.querySelector('nav[aria-label="Breadcrumb"] > ol')).not.toBeNull();
    expect(steps(root).map((li) => li.textContent?.trim())).toEqual([
      'Projects',
      'Beach house',
      'Proposal A',
    ]);
    expect([...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/app/projects',
      '/project',
    ]);
    expect(steps(root).map((li) => li.getAttribute('aria-current'))).toEqual([null, null, 'page']);
    // The icons and the doors are decoration.
    expect(root.querySelectorAll('svg:not([aria-hidden="true"])')).toHaveLength(0);
  });

  it('keeps query parameters on a link', async () => {
    const go = await start();
    const root = await go('/compare');
    expect(root.querySelectorAll('a')[1].getAttribute('href')).toBe('/project?version=v2');
  });

  it('does not call Projects the current page while the rest of the path loads', async () => {
    const go = await start();
    const root = await go('/loading');
    expect(steps(root)).toHaveLength(1);
    expect(root.querySelector('[aria-current]')).toBeNull();
  });

  it('opens a door only for the steps the last page did not have', async () => {
    const go = await start();
    expect(added(await go('/project'))).toEqual(['Projects', 'Beach house']);
    expect(added(await go('/house'))).toEqual(['Proposal A']);
    expect(added(await go('/project'))).toEqual([]);
  });

  it('starts again after a page without a path', async () => {
    const go = await start();
    await go('/project');
    await go('/app/projects');
    expect(added(await go('/project'))).toEqual(['Projects', 'Beach house']);
  });
});
