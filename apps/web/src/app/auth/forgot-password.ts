import { ChangeDetectionStrategy, Component, signal, inject } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import { Alert, Button, FormField, Input, controlError } from '@spacecraft/shared/ui';

@Component({
  selector: 'sc-forgot-password',
  imports: [ReactiveFormsModule, RouterLink, Alert, Button, FormField, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth-page.scss',
  template: `
    <div class="auth">
      <header class="auth__header">
        <p class="sc-eyebrow">Account recovery</p>
        <h1>Reset your password</h1>
        <p>Enter the email address you signed up with and we'll send you a link to choose a new password.</p>
      </header>

      <form class="auth__card sc-form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        @if (sent()) {
          <sc-alert tone="success">{{ sent() }} The link works for 60 minutes.</sc-alert>
        } @else if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }
        <sc-form-field label="Email" [error]="emailError()">
          <input scInput type="email" formControlName="email" autocomplete="email" inputmode="email" />
        </sc-form-field>
        <button scButton type="submit" [block]="true" [disabled]="busy()">
          {{ busy() ? 'Sending…' : 'Send reset link' }}
        </button>
      </form>

      <p class="auth__footer"><a routerLink="/auth/login">Back to sign in</a></p>
    </div>
  `,
})
export class ForgotPassword {
  private readonly auth = inject(AuthService);

  // ngSubmit only fires on forms with a [formGroup] (or NgForm) directive, so even one field gets a group.
  protected readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
  });
  protected readonly email = this.form.controls.email;
  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly sent = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected emailError(): string | null {
    return controlError(this.email, this.submitted());
  }

  protected async submit(): Promise<void> {
    this.submitted.set(true);
    this.error.set(null);
    if (this.email.invalid) {
      return;
    }
    this.busy.set(true);
    try {
      // The answer is the same whether or not the address has an account (no enumeration).
      this.sent.set((await this.auth.forgotPassword(this.email.value.trim())).message);
    } catch (e) {
      this.sent.set(null);
      this.error.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(false);
    }
  }
}
