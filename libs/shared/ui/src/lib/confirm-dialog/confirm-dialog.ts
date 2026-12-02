import { ChangeDetectionStrategy, Component, ElementRef, input, viewChild } from '@angular/core';
import { Button } from '../button/button';

let nextId = 0;

/**
 * A confirmation step for destructive or consequential actions, on the native modal `<dialog>` (focus trap,
 * Esc, inert page). Focus starts on Cancel so a stray Enter never confirms. The projected content explains
 * the consequence.
 *
 * ```html
 * <sc-confirm-dialog #confirm heading="Deactivate account?" confirmLabel="Deactivate" tone="danger">
 *   <p>They are signed out everywhere at once.</p>
 * </sc-confirm-dialog>
 * ```
 * ```ts
 * if (await this.confirm().ask()) { ... }
 * ```
 */
@Component({
  selector: 'sc-confirm-dialog',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: ':host { display: contents; }',
  template: `
    <dialog
      #dialog
      [attr.aria-labelledby]="headingId"
      [attr.aria-describedby]="bodyId"
      (close)="settle(dialog.returnValue === 'confirm')"
    >
      <div class="sc-dialog__body">
        <h2 [id]="headingId">{{ heading() }}</h2>
        <div [id]="bodyId" class="confirm__body"><ng-content /></div>
        <div class="sc-dialog__actions">
          <button
            [scButton]="tone() === 'danger' ? 'danger' : 'primary'"
            type="button"
            (click)="dialog.close('confirm')"
          >
            {{ confirmLabel() }}
          </button>
          <button scButton="ghost" type="button" autofocus (click)="dialog.close('cancel')">Cancel</button>
        </div>
      </div>
    </dialog>
  `,
})
export class ConfirmDialog {
  readonly heading = input.required<string>();
  readonly confirmLabel = input('Confirm');
  readonly tone = input<'default' | 'danger'>('default');

  protected readonly headingId = `sc-confirm-${nextId}-heading`;
  protected readonly bodyId = `sc-confirm-${nextId++}-body`;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private pending: ((confirmed: boolean) => void) | null = null;

  /** Opens the dialog; resolves `true` only when the confirm button is pressed. */
  ask(): Promise<boolean> {
    this.settle(false);
    const dialog = this.dialog().nativeElement;
    dialog.returnValue = '';
    return new Promise<boolean>((resolve) => {
      this.pending = resolve;
      dialog.showModal();
    });
  }

  protected settle(confirmed: boolean): void {
    const resolve = this.pending;
    this.pending = null;
    resolve?.(confirmed);
  }
}
