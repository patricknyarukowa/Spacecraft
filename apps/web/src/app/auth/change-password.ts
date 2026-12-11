import { ChangeDetectionStrategy, Component, ElementRef, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import {
  Alert,
  Button,
  FormField,
  Input,
  PasswordGuidance,
  RevealPassword,
  applyServerErrors,
  controlError,
  focusFirstInvalid,
  matchingValidator,
} from '@spacecraft/shared/ui';

/**
 * Two modes: a forced change after signing in with a temporary password (scoped token, no current password), and
 * a voluntary change from the account page (current password required). Both end every other session.
 */
@Component({
  selector: 'sc-change-password',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    Alert,
    Button,
    FormField,
    Input,
    PasswordGuidance,
    RevealPassword,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth-page.scss',
  template: `
    <div class="auth">
      <header class="auth__header">
        <p class="sc-eyebrow">Security</p>
        <h1>{{ forced ? 'Choose your own password' : 'Change your password' }}</h1>
        <p>
          @if (forced) {
            You signed in with a temporary password. Choose a new one to continue.
          } @else {
            You'll stay signed in here and be signed out everywhere else.
          }
        </p>
      </header>

      <form class="auth__card sc-form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        @if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }
        @if (!forced) {
          <sc-form-field label="Current password" [error]="err('currentPassword')">
            <input
              scInput
              #cur
              type="password"
              formControlName="currentPassword"
              autocomplete="current-password"
            />
            <sc-reveal-password [for]="cur" />
          </sc-form-field>
        }
        <sc-form-field label="New password" [error]="err('newPassword')" [describedBy]="guide.rulesId">
          <input scInput #pw type="password" formControlName="newPassword" autocomplete="new-password" />
          <sc-reveal-password [for]="pw" />
        </sc-form-field>
        <sc-password-guidance
          #guide
          [password]="newPassword()"
          [email]="auth.user()?.email ?? null"
          [displayName]="auth.user()?.displayName ?? null"
        />
        <sc-form-field label="Confirm new password" [error]="err('confirm')">
          <input scInput #pw2 type="password" formControlName="confirm" autocomplete="new-password" />
          <sc-reveal-password [for]="pw2" />
        </sc-form-field>
        <button scButton type="submit" [block]="true" [disabled]="busy()">
          {{ busy() ? 'Saving…' : 'Save new password' }}
        </button>
      </form>

      @if (!forced) {
        <p class="auth__footer"><a routerLink="/app/account">Back to your account</a></p>
      }
    </div>
  `,
})
export class ChangePassword {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly forced = this.auth.passwordChangePending();
  protected readonly form = new FormGroup(
    {
      currentPassword: new FormControl('', {
        nonNullable: true,
        validators: this.forced ? [] : [Validators.required],
      }),
      newPassword: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.minLength(12), Validators.maxLength(128)],
      }),
      confirm: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    },
    { validators: matchingValidator('newPassword', 'confirm') },
  );
  protected readonly newPassword = toSignal(this.form.controls.newPassword.valueChanges, {
    initialValue: '',
  });

  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected err(name: keyof typeof this.form.controls): string | null {
    return controlError(this.form.controls[name], this.submitted());
  }

  protected async submit(): Promise<void> {
    this.submitted.set(true);
    this.error.set(null);
    if (this.form.invalid) {
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    this.busy.set(true);
    try {
      const { currentPassword, newPassword } = this.form.getRawValue();
      await this.auth.changePassword(this.forced ? null : currentPassword, newPassword);
      await this.router.navigate(this.forced ? ['/app'] : ['/app/account'], {
        state: { notice: 'Your password has been changed.' },
      });
    } catch (e) {
      const error = ApiError.from(e);
      if (error.code === 'change_expired' || error.status === 401) {
        await this.router.navigate(['/auth/login'], { queryParams: { reason: 'expired' } });
        return;
      }
      if (applyServerErrors(this.form, error.fieldErrors)) {
        focusFirstInvalid(this.host.nativeElement);
      } else {
        this.error.set(error.userMessage);
      }
    } finally {
      this.busy.set(false);
    }
  }
}
