import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { IonButton } from '@ionic/angular';
import { AccountService, ApiError, AuthService, needsPrivacyNotice } from '@spacecraft/shared/data-access';
import { environment } from '../../environments/environment';

/** Asks a signed-in user, once, to read the privacy notice after it has changed (ADR-104). */
@Component({
  selector: 'sc-privacy-update',
  imports: [IonButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shown()) {
      <section class="update" aria-labelledby="privacy-update-title">
        <h2 id="privacy-update-title">We've updated our privacy notice</h2>
        <p>
          It now says who is responsible for your information, who else handles it, and how to use your rights
          or complain. <a [href]="privacyUrl" rel="noopener">Read the notice</a> (opens in your browser).
        </p>
        @if (problem()) {
          <p class="error" role="alert">{{ problem() }}</p>
        }
        <ion-button size="small" (click)="acknowledge()" [disabled]="busy()">I've read it</ion-button>
      </section>
    }
  `,
  styles: `
    .update {
      margin-block: var(--sc-space-4);
      padding: var(--sc-space-4);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
    }

    h2 {
      margin: 0;
      font-family: var(--sc-font-sans);
      font-size: var(--sc-text-md);
      font-weight: var(--sc-weight-medium);
    }

    p {
      margin: var(--sc-space-2) 0;
      color: var(--sc-color-text-muted);
      font-size: var(--sc-text-sm);
    }

    .error {
      color: var(--sc-color-danger);
    }
  `,
})
export class PrivacyUpdate {
  private readonly auth = inject(AuthService);
  private readonly accounts = inject(AccountService);
  protected readonly privacyUrl = `${environment.webAppUrl}/privacy`;
  protected readonly busy = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly shown = computed(
    () => this.auth.status() === 'authenticated' && needsPrivacyNotice(this.auth.user()),
  );

  protected async acknowledge(): Promise<void> {
    this.busy.set(true);
    this.problem.set(null);
    try {
      await this.accounts.acceptPrivacyNotice();
    } catch (e) {
      this.problem.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(false);
    }
  }
}
