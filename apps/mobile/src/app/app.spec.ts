import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideIonicAngular } from '@ionic/angular';
import { AuthService, provideApiConfig } from '@spacecraft/shared/data-access';
import { HomePage } from './home/home.page';

describe('HomePage (mobile)', () => {
  let http: HttpTestingController;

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
});
