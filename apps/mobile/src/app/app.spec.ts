import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideIonicAngular } from '@ionic/angular';
import { provideApiConfig } from '@spacecraft/shared/data-access';
import { HomePage } from './home/home.page';

describe('HomePage (mobile)', () => {
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        provideIonicAngular({ mode: 'md' }),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideApiConfig({ baseUrl: 'http://10.0.2.2:5180' }),
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('calls the API by absolute origin and shows its status', async () => {
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();

    http.expectOne('http://10.0.2.2:5180/health/ready').flush({ status: 'Healthy' });
    fixture.detectChanges();
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('See a space before you change it');
    expect(el.querySelector('sc-status-badge')?.textContent).toContain('All systems normal');
  });

  it('stops polling when the page is destroyed', () => {
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    http.expectOne('http://10.0.2.2:5180/health/ready').flush({ status: 'Healthy' });

    fixture.destroy();
    http.expectNone('http://10.0.2.2:5180/health/ready');
  });
});
