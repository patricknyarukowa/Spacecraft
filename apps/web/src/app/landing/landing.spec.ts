import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Landing } from './landing';

describe('Landing', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [Landing],
      providers: [provideRouter([])],
    }).compileComponents();
    const fixture = TestBed.createComponent(Landing);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('has a single h1 with the value proposition', async () => {
    const el = await render();
    const h1s = el.querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toContain('See a space before you change it');
  });

  it('explains the three steps in order', async () => {
    const el = await render();
    const titles = Array.from(el.querySelectorAll('#how-it-works .step h3')).map((h) =>
      h.textContent?.trim(),
    );
    expect(titles).toEqual(['Capture', 'Model', 'Redesign']);
  });

  it('addresses all four personas', async () => {
    const el = await render();
    expect(el.querySelectorAll('#who-its-for .persona')).toHaveLength(4);
  });

  it('gives the illustration an accessible name', async () => {
    const el = await render();
    const svg = el.querySelector('sc-hero-illustration svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.querySelector('title')?.textContent?.length).toBeGreaterThan(10);
  });

  it('points calls to action at registration', async () => {
    const el = await render();
    const ctas = Array.from(el.querySelectorAll('a[href="/auth/register"]'));
    expect(ctas.length).toBeGreaterThanOrEqual(2);
  });
});
