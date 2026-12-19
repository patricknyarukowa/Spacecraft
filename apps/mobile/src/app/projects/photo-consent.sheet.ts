import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { IonButton, IonButtons, IonContent, IonHeader, IonModal, IonTitle, IonToolbar } from '@ionic/angular';
import { PHOTO_NOTICE_VERSION } from '@spacecraft/projects/state';
import { AccountService, ApiError } from '@spacecraft/shared/data-access';
import { Alert } from '@spacecraft/shared/ui';
import { environment } from '../../environments/environment';

/**
 * Photo consent (POPIA, ADR-037), as a sheet. Same wording as the web dialog; the server records the notice
 * version and refuses uploads without it. The full notice lives on the web app and opens in the browser.
 */
@Component({
  selector: 'sc-photo-consent-sheet',
  imports: [IonModal, IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonContent, Alert],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .consent {
      display: grid;
      gap: var(--sc-space-4);
    }
    ul {
      display: grid;
      gap: var(--sc-space-2);
      margin: 0;
      padding-inline-start: var(--sc-space-5);
    }
    h2,
    p {
      margin: 0;
    }
  `,
  template: `
    <ion-modal [isOpen]="open()" (didDismiss)="settle()">
      <ng-template>
        <ion-header>
          <ion-toolbar>
            <ion-buttons slot="start"><ion-button (click)="open.set(false)">Not now</ion-button></ion-buttons>
            <ion-title>Your photos</ion-title>
          </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
          <div class="consent">
            <h2>
              {{
                purpose() === 'plan'
                  ? 'Before you add a floor plan'
                  : purpose() === 'read'
                    ? 'Before we read your plan'
                    : 'Before you add photos'
              }}
            </h2>
            <p>
              Photos of your rooms show the inside of your home, so we treat them as personal information.
            </p>
            <ul>
              <li>
                Every photo is re-processed when it arrives. Location, camera details and other hidden data
                are removed.
              </li>
              <li>
                Only you can see your photos. They are stored privately and shown through links that expire
                after a few minutes.
              </li>
              <li>We keep them until you delete them, their room or project, or your account.</li>
              <li>
                If you ask us to build a 3D room from photos, our own server analyses the ones you choose.
                They are never sent to an outside AI service.
              </li>
              <li>We never share your photos or use them to train AI or for advertising.</li>
              <li>
                Floor plans you upload are handled the same way, because they can show your address or names.
                If you press Find rooms, our own server reads the plan to suggest rooms. It is never sent to
                an outside AI service.
              </li>
            </ul>
            <p>
              <!-- The WebView hands links to other hosts to the system browser (Capacitor's navigation policy). -->
              Read the full <a [href]="privacyUrl" rel="noopener">privacy notice</a> (opens in your browser).
            </p>
            @if (error()) {
              <sc-alert tone="danger">{{ error() }}</sc-alert>
            }
            <ion-button expand="block" (click)="agree()" [disabled]="busy()">
              {{
                busy()
                  ? 'Saving…'
                  : purpose() === 'plan'
                    ? 'I agree, add the plan'
                    : purpose() === 'read'
                      ? 'I agree, find rooms'
                      : 'I agree, add photos'
              }}
            </ion-button>
          </div>
        </ion-content>
      </ng-template>
    </ion-modal>
  `,
})
export class PhotoConsentSheet {
  private readonly accounts = inject(AccountService);
  private pending: ((agreed: boolean) => void) | null = null;
  private agreed = false;

  protected readonly privacyUrl = `${environment.webAppUrl}/privacy#photos`;
  protected readonly open = signal(false);
  /** A floor plan gets its own heading and button (ADR-138); the notice is the same. */
  protected readonly purpose = signal<'add' | 'plan' | 'read'>('add');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Opens the notice; resolves true once consent has been recorded by the server. */
  ask(purpose: 'add' | 'plan' | 'read' = 'add'): Promise<boolean> {
    this.settle();
    this.purpose.set(purpose);
    this.agreed = false;
    this.error.set(null);
    return new Promise<boolean>((resolve) => {
      this.pending = resolve;
      this.open.set(true);
    });
  }

  protected async agree(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.accounts.recordPhotoConsent(PHOTO_NOTICE_VERSION);
      this.agreed = true;
      this.open.set(false);
    } catch (e) {
      this.error.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(false);
    }
  }

  protected settle(): void {
    this.open.set(false);
    const resolve = this.pending;
    this.pending = null;
    resolve?.(this.agreed);
  }
}
