import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import { Alert, Button, FormField, Input, controlError } from '@spacecraft/shared/ui';

/** After registration (or when sign-in finds an unconfirmed address): explains the next step and offers a resend. */
@Component({
  selector: 'sc-check-email',
  imports: [ReactiveFormsModule, RouterLink, Alert, Button, FormField, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth-page.scss',
  template: `
    <div class="auth">
      <header class="auth__header">
        <p class="sc-eyebrow">One more step</p>
        <h1>Check your email</h1>
        <p>
          @if (knownEmail) {
            We sent a confirmation link to <strong>{{ knownEmail }}</strong>.
          } @else {
            We sent you a confirmation link.
          }
          Open it on this device to activate your account. The link works for 24 hours.
        </p>
      </header>

      <form class="auth__card sc-form" [formGroup]="form" (ngSubmit)="resend()" novalidate>
        @if (message()) {
          <sc-alert [tone]="failed() ? 'danger' : 'success'">{{ message() }}</sc-alert>
        }
        <p class="sc-muted">No email? Check your spam folder, or send a new link.</p>
        @if (!knownEmail) {
          <sc-form-field label="Email" [error]="emailError()">
            <input scInput type="email" formControlName="email" autocomplete="email" inputmode="email" />
          </sc-form-field>
        }
        <button scButton="secondary" type="submit" [block]="true" [disabled]="busy()">
          {{ busy() ? 'Sending…' : 'Send a new link' }}
        </button>
      </form>

      <p class="auth__footer"><a routerLink="/auth/login">Back to sign in</a></p>
    </div>
  `,
})
export class CheckEmail {
  private readonly auth = inject(AuthService);

  protected readonly knownEmail: string | null = readStateEmail(inject(Router));
  protected readonly form = new FormGroup({
    email: new FormControl(this.knownEmail ?? '', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
  });
  protected readonly email = this.form.controls.email;
  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly failed = signal(false);

  protected emailError(): string | null {
    return controlError(this.email, this.submitted());
  }

  protected async resend(): Promise<void> {
    this.submitted.set(true);
    if (this.email.invalid) {
      return;
    }
    this.busy.set(true);
    try {
      const result = await this.auth.resendConfirmation(this.email.value.trim());
      this.failed.set(false);
      this.message.set(result.message);
    } catch (e) {
      this.failed.set(true);
      this.message.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(false);
    }
  }
}

function readStateEmail(router: Router): string | null {
  const state = router.currentNavigation()?.extras.state ?? history.state;
  const email = (state as { email?: unknown } | null)?.email;
  return typeof email === 'string' && email.length > 0 ? email : null;
}
