import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AccountService, ApiError, AuthService, needsPrivacyNotice } from '@spacecraft/shared/data-access';
import { Button } from '@spacecraft/shared/ui';

/**
 * Asks a signed-in user, once, to read the privacy notice after it has changed (ADR-104). Accounts created since
 * version 2 acknowledged it at registration and never see this.
 */
@Component({
  selector: 'sc-privacy-update',
  imports: [RouterLink, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shown()) {
      <section class="sc-container update" aria-labelledby="privacy-update-title">
        <div class="update__text">
          <h2 id="privacy-update-title">We've updated our privacy notice</h2>
          <p>
            It now says who is responsible for your information, who else handles it, and how to use your
            rights or complain.
          </p>
          @if (problem()) {
            <p class="update__error" role="alert">{{ problem() }}</p>
          }
        </div>
        <div class="update__actions">
          <a scButton="secondary" size="sm" routerLink="/privacy">Read the notice</a>
          <button scButton size="sm" type="button" (click)="acknowledge()" [disabled]="busy()">
            I've read it
          </button>
        </div>
      </section>
    }
  `,
  styles: `
    .update {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--sc-space-3) var(--sc-space-6);
      padding-block: var(--sc-space-4);
      border-block-end: var(--sc-border-width) solid var(--sc-color-border);
    }

    .update__text {
      flex: 1 1 24rem;
    }

    h2 {
      margin: 0;
      font-family: var(--sc-font-sans);
      font-size: var(--sc-text-md);
      font-weight: var(--sc-weight-medium);
    }

    p {
      margin: var(--sc-space-1) 0 0;
      color: var(--sc-color-text-muted);
      font-size: var(--sc-text-sm);
    }

    .update__error {
      color: var(--sc-color-danger);
    }

    .update__actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
    }
  `,
})
export class PrivacyUpdate {
  private readonly auth = inject(AuthService);
  private readonly accounts = inject(AccountService);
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
