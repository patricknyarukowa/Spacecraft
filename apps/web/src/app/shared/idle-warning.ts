import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { IdleSession } from '@spacecraft/shared/data-access';
import { Button } from '@spacecraft/shared/ui';

/**
 * The last minute before an idle session ends, and the cover while it does. Moving the mouse doesn't dismiss it; the
 * buttons and Esc do. The seconds are for the eye: screen readers hear the message once, then at 30 and 10 seconds.
 */
@Component({
  selector: 'sc-idle-warning',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog
      #dialog
      role="alertdialog"
      tabindex="-1"
      aria-labelledby="sc-idle-title"
      aria-describedby="sc-idle-text"
      (cancel)="dismissed($event)"
      (close)="closed()"
    >
      <div class="sc-dialog__body">
        @if (ending()) {
          <h2 id="sc-idle-title">Signing you out…</h2>
          <p id="sc-idle-text">Saving your work first.</p>
        } @else {
          <h2 id="sc-idle-title">Are you still there?</h2>
          <div id="sc-idle-text" class="text">
            <p>You haven't done anything for a while, so you'll be signed out within a minute.</p>
            @if (idle.unsaved()) {
              <p class="unsaved">
                This page has changes that aren't saved. Stay signed in to save them, or they'll be lost.
              </p>
            }
          </div>
          <p class="count" aria-hidden="true">
            Signing out in <strong>{{ idle.secondsLeft() }}</strong> s
          </p>
          <div class="sc-dialog__actions">
            <button scButton type="button" autofocus (click)="idle.stay()">Stay signed in</button>
            <button scButton="ghost" type="button" (click)="idle.signOutNow()">Sign out now</button>
          </div>
        }
        <p class="sc-visually-hidden" role="status">{{ announcement() }}</p>
      </div>
    </dialog>
  `,
  styles: `
    :host {
      display: contents;
    }

    .text {
      display: grid;
      gap: var(--sc-space-3);
    }

    .unsaved {
      color: var(--sc-color-danger);
    }

    .count {
      color: var(--sc-color-text-muted);
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class IdleWarning {
  protected readonly idle = inject(IdleSession);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly ending = computed(() => this.idle.phase() === 'ending');
  private readonly shown = computed(() => this.ending() || this.idle.phase() === 'warning');
  protected readonly announcement = computed(() => {
    if (this.idle.phase() !== 'warning' || this.idle.secondsLeft() > 30) return '';
    return this.idle.secondsLeft() > 10 ? 'Signing out in 30 seconds.' : 'Signing out in 10 seconds.';
  });

  constructor() {
    effect(() => {
      const dialog = this.dialog().nativeElement;
      if (this.shown() && !dialog.open) dialog.showModal();
      else if (!this.shown() && dialog.open) dialog.close();
      // The buttons are gone by then, and focus with them.
      if (this.ending()) dialog.focus();
    });
  }

  /** Esc. */
  protected dismissed(event: Event): void {
    event.preventDefault();
    this.idle.stay();
  }

  /** Browsers close a dialog on a repeated Esc without asking: that is still "stay", and never uncovers a sign-out. */
  protected closed(): void {
    if (this.ending()) this.dialog().nativeElement.showModal();
    else this.idle.stay();
  }
}
