import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger';

/**
 * Small pill with a dot and a text label. Status is never conveyed by colour alone:
 * the label is always rendered (WCAG 1.4.1).
 */
@Component({
  selector: 'sc-status-badge',
  template: `<span class="dot" aria-hidden="true"></span><span class="label"><ng-content /></span>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-tone]': 'tone()',
  },
  styles: `
    :host {
      --_fg: var(--sc-color-text-muted);
      --_bg: var(--sc-color-surface-sunken);
      display: inline-flex;
      align-items: center;
      gap: var(--sc-space-2);
      padding: var(--sc-space-1) var(--sc-space-3);
      border-radius: var(--sc-radius-pill);
      background: var(--_bg);
      color: var(--_fg);
      font-size: var(--sc-text-xs);
      line-height: var(--sc-leading-xs);
      font-weight: var(--sc-weight-medium);
    }
    :host([data-tone='success']) {
      --_fg: var(--sc-color-success);
      --_bg: var(--sc-color-success-soft);
    }
    :host([data-tone='warning']) {
      --_fg: var(--sc-color-warning);
      --_bg: var(--sc-color-warning-soft);
    }
    :host([data-tone='danger']) {
      --_fg: var(--sc-color-danger);
      --_bg: var(--sc-color-danger-soft);
    }
    .dot {
      width: 0.5rem;
      height: 0.5rem;
      border-radius: 50%;
      background: currentColor;
    }
  `,
})
export class StatusBadge {
  readonly tone = input<StatusTone>('neutral');
}
