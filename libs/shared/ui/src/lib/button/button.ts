import { Directive, input } from '@angular/core';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

/**
 * Applied to native `<button>` / `<a>` so native semantics, focus and keyboard
 * behaviour are kept (no wrapper element). Styles live in the global
 * `styles/_button.scss` partial, included by `spacecraft.scss`.
 *
 * Usage: `<button scButton="secondary" size="sm">Cancel</button>`
 */
@Directive({
  selector: 'button[scButton], a[scButton]',
  host: {
    class: 'sc-button',
    '[class.sc-button--primary]': "variant() === 'primary'",
    '[class.sc-button--secondary]': "variant() === 'secondary'",
    '[class.sc-button--ghost]': "variant() === 'ghost'",
    '[class.sc-button--danger]': "variant() === 'danger'",
    '[class.sc-button--sm]': "size() === 'sm'",
    '[class.sc-button--lg]': "size() === 'lg'",
    '[class.sc-button--block]': 'block()',
  },
})
export class Button {
  /** Variant; the bare attribute (`scButton=""`) means primary. */
  readonly variant = input<ButtonVariant, ButtonVariant | ''>('primary', {
    alias: 'scButton',
    transform: (v) => (v === '' ? 'primary' : v),
  });
  readonly size = input<ButtonSize>('md');
  readonly block = input(false);
}
