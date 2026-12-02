import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

export type AlertTone = 'info' | 'success' | 'danger';

/**
 * Form-level message. Errors use `role="alert"` (announced immediately); info and success use `role="status"`
 * (announced politely). The tone is also stated in text for screen readers, never by colour alone.
 */
@Component({
  selector: 'sc-alert',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'sc-alert',
    '[attr.data-tone]': 'tone()',
    '[attr.role]': 'role()',
  },
  template: `
    <span class="sc-visually-hidden">{{ toneLabel() }}</span>
    <div class="sc-alert__body"><ng-content /></div>
  `,
  styles: `
    :host {
      --_fg: var(--sc-color-text);
      --_bg: var(--sc-color-surface-sunken);
      --_border: var(--sc-color-border-strong);
      display: block;
      padding: var(--sc-space-3) var(--sc-space-4);
      border: var(--sc-border-width) solid var(--_border);
      border-inline-start-width: 3px;
      border-radius: var(--sc-radius-sm);
      background: var(--_bg);
      color: var(--_fg);
      font-size: var(--sc-text-sm);
      line-height: var(--sc-leading-sm);
    }
    :host([data-tone='success']) {
      --_bg: var(--sc-color-success-soft);
      --_border: var(--sc-color-success);
    }
    :host([data-tone='danger']) {
      --_bg: var(--sc-color-danger-soft);
      --_border: var(--sc-color-danger);
    }
    .sc-alert__body ::ng-deep a {
      color: inherit;
      font-weight: var(--sc-weight-medium);
    }
  `,
})
export class Alert {
  readonly tone = input<AlertTone>('info');
  protected readonly role = computed(() => (this.tone() === 'danger' ? 'alert' : 'status'));
  protected readonly toneLabel = computed(
    () => ({ info: 'Note:', success: 'Success:', danger: 'Error:' })[this.tone()],
  );
}
