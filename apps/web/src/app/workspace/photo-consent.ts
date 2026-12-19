import { ChangeDetectionStrategy, Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { AccountService, ApiError } from '@spacecraft/shared/data-access';
import { PHOTO_NOTICE_VERSION } from '@spacecraft/projects/state';
import { Alert, Button } from '@spacecraft/shared/ui';

/**
 * Photo consent (POPIA, ADR-037). Room photos show the inside of someone's home, and a floor plan can show an address
 * or names, so before the first upload the person reads what happens to them and agrees. The server records the notice
 * version and refuses photo and plan uploads and photo jobs without it (ADR-116, ADR-138); this dialog only asks.
 */
@Component({
  selector: 'sc-photo-consent',
  imports: [Alert, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: contents;
    }
    ul {
      display: grid;
      gap: var(--sc-space-2);
      margin: 0;
      padding-inline-start: var(--sc-space-5);
    }
    p {
      margin: 0;
    }
  `,
  template: `
    <dialog #dialog class="sc-dialog--wide" aria-labelledby="consent-title" (close)="settle()">
      <div class="sc-dialog__body">
        <h2 id="consent-title">
          {{
            purpose() === 'analyse'
              ? 'Before we look at your photos'
              : purpose() === 'plan'
                ? 'Before you add a floor plan'
                : purpose() === 'read'
                  ? 'Before we read your plan'
                  : 'Before you add photos'
          }}
        </h2>
        <p>Photos of your rooms show the inside of your home, so we treat them as personal information.</p>
        <ul>
          <li>
            Every photo is re-processed when it arrives. Location, camera details and other hidden data are
            removed.
          </li>
          <li>
            Only you can see your photos. They are stored privately and shown through links that expire after
            a few minutes.
          </li>
          <li>We keep them until you delete them, their room or project, or your account.</li>
          <li>
            If you ask us to build a 3D room from photos, our own server analyses the ones you choose. They
            are never sent to an outside AI service.
          </li>
          <li>We never share your photos or use them to train AI or for advertising.</li>
          <li>
            Floor plans you upload are handled the same way, because they can show your address or names. If
            you press Find rooms, our own server reads the plan to suggest rooms. It is never sent to an
            outside AI service.
          </li>
        </ul>
        <p>
          Read the full
          <a href="/privacy#photos" target="_blank" rel="noopener">privacy notice (opens in a new tab)</a>.
        </p>
        @if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }
        <div class="sc-dialog__actions">
          <button scButton type="button" (click)="agree()" [disabled]="busy()">
            {{
              busy()
                ? 'Saving…'
                : purpose() === 'analyse'
                  ? 'I agree, check photos'
                  : purpose() === 'plan'
                    ? 'I agree, add the plan'
                    : purpose() === 'read'
                      ? 'I agree, find rooms'
                      : 'I agree, add photos'
            }}
          </button>
          <button scButton="ghost" type="button" autofocus (click)="dialog.close()">Not now</button>
        </div>
      </div>
    </dialog>
  `,
})
export class PhotoConsent {
  private readonly accounts = inject(AccountService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private pending: ((agreed: boolean) => void) | null = null;
  private agreed = false;

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Same notice either way; only the heading and button say what happens next. */
  protected readonly purpose = signal<'add' | 'analyse' | 'plan' | 'read'>('add');

  /** Opens the notice; resolves true once consent has been recorded by the server. */
  ask(purpose: 'add' | 'analyse' | 'plan' | 'read' = 'add'): Promise<boolean> {
    this.settle();
    this.purpose.set(purpose);
    this.agreed = false;
    this.error.set(null);
    return new Promise<boolean>((resolve) => {
      this.pending = resolve;
      this.dialog().nativeElement.showModal();
    });
  }

  protected async agree(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.accounts.recordPhotoConsent(PHOTO_NOTICE_VERSION);
      this.agreed = true;
      this.dialog().nativeElement.close();
    } catch (e) {
      this.error.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(false);
    }
  }

  protected settle(): void {
    const resolve = this.pending;
    this.pending = null;
    resolve?.(this.agreed);
  }
}
