import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ActionSheetController, provideIonicAngular } from '@ionic/angular';
import { AuthService, provideApiConfig } from '@spacecraft/shared/data-access';
import { HomePage } from './home/home.page';

describe('HomePage (mobile)', () => {
  let http: HttpTestingController;
  let sheetChoice: string | undefined;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        provideIonicAngular({ mode: 'md' }),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: 'http://10.0.2.2:5180' }),
        {
          provide: AuthService,
          useValue: { user: signal({ displayName: 'Ada Lovelace' }), status: signal('authenticated') },
        },
        {
          provide: ActionSheetController,
          useValue: {
            create: vi.fn(async () => ({
              present: vi.fn().mockResolvedValue(undefined),
              onDidDismiss: vi.fn(async () => ({ data: sheetChoice })),
            })),
          },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('calls the API by absolute origin and shows its status', async () => {
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();

    http.expectOne('http://10.0.2.2:5180/health/ready').flush({ status: 'Healthy' });
    http
      .expectOne((r) => r.url === 'http://10.0.2.2:5180/api/v1/projects')
      .flush({ items: [], page: 1, pageSize: 24, totalCount: 0 });
    await fixture.whenStable();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('See a space before you change it');
    expect(el.querySelector('.eyebrow')?.textContent).toContain('Hello, Ada');
    expect(el.querySelector('sc-status-badge')?.textContent).toContain('All systems normal');
    expect(el.textContent).toContain('Start your first project');
  });

  it('stops polling when the page is destroyed', () => {
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    http.expectOne('http://10.0.2.2:5180/health/ready').flush({ status: 'Healthy' });
    http
      .expectOne((r) => r.url === 'http://10.0.2.2:5180/api/v1/projects')
      .flush({ items: [], page: 1, pageSize: 24, totalCount: 0 });

    fixture.destroy();
    http.expectNone('http://10.0.2.2:5180/health/ready');
  });

  function started() {
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    http.expectOne('http://10.0.2.2:5180/health/ready').flush({ status: 'Healthy' });
    http
      .expectOne((r) => r.url === 'http://10.0.2.2:5180/api/v1/projects')
      .flush({ items: [], page: 1, pageSize: 24, totalCount: 0 });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    // Protected members are reached through an untyped handle in tests only.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { fixture, page: fixture.componentInstance as any, navigate };
  }

  it('offers three ways to start, and the room wizard opens its own page', async () => {
    const { fixture, page, navigate } = started();
    sheetChoice = 'wizard';
    await page.openCreate();
    const sheets = TestBed.inject(ActionSheetController) as unknown as { create: ReturnType<typeof vi.fn> };
    expect(sheets.create.mock.calls[0][0].buttons.map((b: { text: string }) => b.text)).toEqual([
      'Start from scratch',
      'Room wizard',
      'Trace a floor plan',
      'Cancel',
    ]);
    expect(navigate).toHaveBeenCalledWith(['/new', 'wizard']);
    expect(page.creating()).toBe(false);
    fixture.destroy();
  });

  it('starts a house from a floor plan with a name and its ground, then opens the plan upload', async () => {
    const { fixture, page, navigate } = started();
    sheetChoice = 'trace';
    const opening = page.openCreate();
    await new Promise((resolve) => setTimeout(resolve));
    http.expectOne((r) => r.url.endsWith('/api/v1/room-templates')).flush([]);
    await opening;
    expect(page.creating()).toBe(true);
    expect(page.startWith()).toBe('trace');
    page.form.controls.name.setValue('Our house');
    page.form.controls.type.setValue('room'); // Ignored: a traced plan always makes a house.
    // Flat unless chosen (PLAN section 21.3); this one is on a hill.
    expect(page.form.controls.ground.value).toBe('flat');
    page.form.controls.ground.setValue('sloped');
    const creating = page.create();
    const request = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/api/v1/projects'));
    expect(request.request.body).toEqual({
      name: 'Our house',
      type: 'house',
      description: null,
      templateId: null,
      ground: 'sloped',
    });
    request.flush({ id: 'p7', name: 'Our house', type: 'house' });
    await creating;
    expect(navigate).toHaveBeenCalledWith(['/projects', 'p7', 'plans', 'new']);
    fixture.destroy();
  });
});
