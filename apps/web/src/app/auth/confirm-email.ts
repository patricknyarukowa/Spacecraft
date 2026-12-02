import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import { Alert, Button } from '@spacecraft/shared/ui';
import { takeLinkFragment } from './link-fragment';

type State = 'working' | 'done' | 'failed';

/** Landing page for `/auth/confirm#uid=…&token=…`. */
@Component({
  selector: 'sc-confirm-email',
  imports: [RouterLink, Alert, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth-page.scss',
  template: `
    <div class="auth">
      <header class="auth__header">
        <p class="sc-eyebrow">Email confirmation</p>
        <h1>
          @switch (state()) {
            @case ('working') {
              Confirming your email…
            }
            @case ('done') {
              You're all set
            }
            @case ('failed') {
              We couldn't confirm your email
            }
          }
        </h1>
      </header>

      <div class="auth__card">
        @switch (state()) {
          @case ('working') {
            <p class="sc-muted" role="status">One moment.</p>
          }
          @case ('done') {
            <sc-alert tone="success">Your email address is confirmed.</sc-alert>
            <a scButton [block]="true" routerLink="/auth/login" [queryParams]="{ reason: 'confirmed' }"
              >Sign in</a
            >
          }
          @case ('failed') {
            <sc-alert tone="danger">{{ error() }}</sc-alert>
            <a scButton="secondary" [block]="true" routerLink="/auth/check-email">Send a new link</a>
          }
        }
      </div>
    </div>
  `,
})
export class ConfirmEmail implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly link = takeLinkFragment(inject(Router));

  protected readonly state = signal<State>('working');
  protected readonly error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const userId = this.link.get('uid');
    const token = this.link.get('token');
    if (!userId || !token) {
      this.fail('This link is incomplete. Open the link from the email again, or request a new one.');
      return;
    }
    try {
      await this.auth.confirmEmail(userId, token);
      this.state.set('done');
    } catch (e) {
      this.fail(ApiError.from(e).userMessage);
    }
  }

  private fail(message: string): void {
    this.error.set(message);
    this.state.set('failed');
  }
}
