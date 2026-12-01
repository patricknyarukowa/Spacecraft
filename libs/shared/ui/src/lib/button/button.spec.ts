import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Button, ButtonVariant } from './button';

@Component({
  imports: [Button],
  template: `
    <button id="default" scButton>Save</button>
    <button id="dynamic" [scButton]="variant()" size="sm" [block]="true">Cancel</button>
    <a id="link" scButton="ghost" href="/x">Link</a>
  `,
})
class Host {
  readonly variant = signal<ButtonVariant>('secondary');
}

describe('Button directive', () => {
  function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const q = (id: string) => fixture.nativeElement.querySelector(`#${id}`) as HTMLElement;
    return { fixture, q };
  }

  it('treats the bare attribute as primary', () => {
    const { q } = render();
    expect(q('default').classList).toContain('sc-button');
    expect(q('default').classList).toContain('sc-button--primary');
  });

  it('applies variant, size and block classes and reacts to changes', async () => {
    const { fixture, q } = render();
    const el = q('dynamic');
    expect(el.classList).toContain('sc-button--secondary');
    expect(el.classList).toContain('sc-button--sm');
    expect(el.classList).toContain('sc-button--block');

    fixture.componentInstance.variant.set('danger');
    await fixture.whenStable();
    expect(el.classList).toContain('sc-button--danger');
    expect(el.classList).not.toContain('sc-button--secondary');
  });

  it('keeps native anchor semantics', () => {
    const { q } = render();
    const a = q('link');
    expect(a.tagName).toBe('A');
    expect(a.getAttribute('href')).toBe('/x');
    expect(a.classList).toContain('sc-button--ghost');
  });
});
