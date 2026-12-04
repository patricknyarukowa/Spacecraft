import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideApiConfig, provideWebAuth } from '@spacecraft/shared/data-access';
import { App } from './app';
import { appRoutes } from './app.routes';

describe('App shell', () => {
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter(appRoutes),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: '' }),
        provideWebAuth(),
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  async function render() {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('renders landmarks and a skip link for keyboard users', async () => {
    const { el } = await render();
    http.expectOne('/health/ready').flush({ status: 'Healthy' });

    expect(el.querySelector('a.sc-skip-link')?.getAttribute('href')).toBe('#main');
    expect(el.querySelector('header')).not.toBeNull();
    expect(el.querySelector('main#main')).not.toBeNull();
    expect(el.querySelector('nav[aria-label="Primary"]')).not.toBeNull();
    expect(el.querySelector('footer')).not.toBeNull();
  });

  it('moves focus to the main content without leaving the page when the skip link is used', async () => {
    const { el } = await render();
    http.expectOne('/health/ready').flush({ status: 'Healthy' });
    const link = el.querySelector<HTMLAnchorElement>('a.sc-skip-link');
    if (!link) throw new Error('skip link missing');
    document.body.appendChild(el);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });

    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(el.querySelector('main#main'));
    el.remove();
  });

  it('shows the live API status in the footer (health wired end to end)', async () => {
    const { fixture, el } = await render();
    const badge = () => el.querySelector('sc-status-badge') as HTMLElement;
    expect(badge().textContent).toContain('Checking service');

    http.expectOne('/health/ready').flush({ status: 'Healthy' });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(badge().textContent).toContain('All systems normal');
    expect(badge().getAttribute('data-tone')).toBe('success');
    expect(badge().getAttribute('role')).toBe('status');
  });

  it('reports an unreachable API', async () => {
    const { fixture, el } = await render();
    http.expectOne('/health/ready').error(new ProgressEvent('error'), { status: 0 });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(el.querySelector('sc-status-badge')?.textContent).toContain('Service unreachable');
  });
});

describe('appRoutes', () => {
  it('ends with a wildcard not-found route', () => {
    expect(appRoutes.at(-1)?.path).toBe('**');
  });

  it('lazy-loads every route except the landing page', () => {
    const eager = appRoutes.filter((r) => r.component);
    expect(eager.map((r) => r.path)).toEqual(['']);
  });
});
