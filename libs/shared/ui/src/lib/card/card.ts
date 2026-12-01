import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Quiet surface with a 1px border and soft radius. Content-projected. */
@Component({
  selector: 'sc-card',
  template: '<ng-content />',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'sc-card',
    '[class.sc-card--interactive]': 'interactive()',
    '[class.sc-card--flush]': 'flush()',
  },
  styles: `
    :host {
      display: block;
      background: var(--sc-color-surface);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      padding: var(--sc-space-6);
      box-shadow: var(--sc-shadow-sm);
      transition:
        box-shadow var(--sc-duration-base) var(--sc-ease-out),
        transform var(--sc-duration-base) var(--sc-ease-out);
    }
    :host(.sc-card--flush) {
      padding: 0;
      overflow: hidden;
    }
    :host(.sc-card--interactive:hover),
    :host(.sc-card--interactive:focus-within) {
      box-shadow: var(--sc-shadow-md);
      transform: translateY(-2px);
    }
  `,
})
export class Card {
  /** Lift on hover/focus (for cards that contain a primary link). */
  readonly interactive = input(false);
  /** Remove padding (for media cards). */
  readonly flush = input(false);
}
