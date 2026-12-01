import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { StatusBadge } from './status-badge';
import { Card } from '../card/card';

@Component({
  imports: [StatusBadge, Card],
  template: `
    <sc-status-badge tone="success">Online</sc-status-badge>
    <sc-status-badge>Unknown</sc-status-badge>
    <sc-card [interactive]="true"><p>Body</p></sc-card>
  `,
})
class Host {}

describe('StatusBadge and Card', () => {
  it('renders the label text alongside a decorative dot (not colour alone)', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const [ok, unknown] = Array.from(
      fixture.nativeElement.querySelectorAll('sc-status-badge'),
    ) as HTMLElement[];

    expect(ok.getAttribute('data-tone')).toBe('success');
    expect(ok.textContent?.trim()).toBe('Online');
    expect(ok.querySelector('.dot')?.getAttribute('aria-hidden')).toBe('true');
    expect(unknown.getAttribute('data-tone')).toBe('neutral');
  });

  it('projects card content and applies the interactive modifier', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('sc-card') as HTMLElement;
    expect(card.classList).toContain('sc-card--interactive');
    expect(card.querySelector('p')?.textContent).toBe('Body');
  });
});
