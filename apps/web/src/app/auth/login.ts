import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiError, AuthService, safeReturnUrl } from '@spacecraft/shared/data-access';
import {
  Alert,
  Button,
  FormField,
  Input,
  RevealPassword,
  applyServerErrors,
  controlError,
  focusFirstInvalid,
} from '@spacecraft/shared/ui';

const NOTICES: Record<string, string> = {
  expired: 'Your session has ended. Please sign in again.',
  'password-reset': 'Your password has been changed. Sign in with the new one.',
  confirmed: 'Your email address is confirmed. You can sign in now.',
  deleted: 'Your account and all its data have been deleted.',
  'signed-out': 'You have been signed out.',
  idle: 'You were signed out after 10 minutes without activity. Sign in to go back to where you were.',
  'idle-unsaved':
    "You were signed out after 10 minutes without activity. Some of your latest changes couldn't be saved.",
};

@Component({
  selector: 'sc-login',
  imports: [ReactiveFormsModule, RouterLink, Alert, Button, FormField, Input, RevealPassword],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth-page.scss',
  template: `
    <div class="auth">
      <header class="auth__header">
        <p class="sc-eyebrow">Welcome back</p>
        <h1>Sign in</h1>
      </header>

      <form class="auth__card sc-form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        @if (notice()) {
          <sc-alert [tone]="noticeTone()">{{ notice() }}</sc-alert>
        }
        @if (unconfirmed()) {
          <sc-alert tone="danger">
            Please confirm your email address first.
            <a routerLink="/auth/check-email" [state]="{ email: form.controls.email.value }"
              >Send a new link</a
            >.
          </sc-alert>
        } @else if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }

        <sc-form-field label="Email" [error]="err('email')">
          <input scInput type="email" formControlName="email" autocomplete="username" inputmode="email" />
        </sc-form-field>

        <sc-form-field label="Password" [error]="err('password')">
          <input scInput #pw type="password" formControlName="password" autocomplete="current-password" />
          <sc-reveal-password [for]="pw" />
        </sc-form-field>

        <div class="auth__row">
          <a routerLink="/auth/forgot">Forgot your password?</a>
        </div>

        <button scButton type="submit" [block]="true" [disabled]="busy()">
          {{ busy() ? 'Signing in…' : 'Sign in' }}
        </button>
      </form>

      <p class="auth__footer">New to Spacecraft? <a routerLink="/auth/register">Create an account</a></p>
    </div>
  `,
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Query parameters (component input binding). */
  readonly returnUrl = input<string>();
  readonly reason = input<string>();

  protected readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });

  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly unconfirmed = signal(false);
  protected readonly notice = computed(() => (this.error() ? null : (NOTICES[this.reason() ?? ''] ?? null)));

  protected readonly noticeTone = computed(() => (this.reason()?.startsWith('idle') ? 'info' : 'success'));

  protected err(name: keyof typeof this.form.controls): string | null {
    return controlError(this.form.controls[name], this.submitted());
  }

  protected async submit(): Promise<void> {
    this.submitted.set(true);
    this.error.set(null);
    this.unconfirmed.set(false);
    if (this.form.invalid) {
      focusFirstInvalid(this.host.nativeElement);
      return;
    }

    this.busy.set(true);
    try {
      const { email, password } = this.form.getRawValue();
      const result = await this.auth.login(email.trim(), password);
      if (result === 'password-change') {
        await this.router.navigateByUrl('/auth/change-password');
      } else if (result === 'two-factor') {
        await this.router.navigate(['/auth/two-factor'], { queryParams: { returnUrl: this.returnUrl() } });
      } else {
        await this.router.navigateByUrl(safeReturnUrl(this.returnUrl(), '/app'));
      }
    } catch (e) {
      const error = ApiError.from(e);
      if (error.code === 'email_not_confirmed') {
        this.unconfirmed.set(true);
      } else if (!applyServerErrors(this.form, error.fieldErrors)) {
        this.error.set(error.userMessage);
      }
      this.form.controls.password.reset();
    } finally {
      this.busy.set(false);
    }
  }
}
