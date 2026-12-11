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
import { takeLinkFragment } from './link-fragment';

/** Landing page for `/auth/reset#email=…&token=…`. */
@Component({
  selector: 'sc-reset-password',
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
        <p class="sc-eyebrow">Account recovery</p>
        <h1>Choose a new password</h1>
        @if (email) {
          <p>
            For <strong>{{ email }}</strong>. You'll be signed out on every device.
          </p>
        }
      </header>

      @if (!email || !token) {
        <div class="auth__card">
          <sc-alert tone="danger">This link is incomplete or has expired. Request a new one.</sc-alert>
          <a scButton="secondary" [block]="true" routerLink="/auth/forgot">Request a new link</a>
        </div>
      } @else {
        <form class="auth__card sc-form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
          @if (error()) {
            <sc-alert tone="danger">
              {{ error() }}
              @if (linkInvalid()) {
                <a routerLink="/auth/forgot">Request a new link</a>.
              }
            </sc-alert>
          }
          <sc-form-field label="New password" [error]="err('newPassword')" [describedBy]="guide.rulesId">
            <input scInput #pw type="password" formControlName="newPassword" autocomplete="new-password" />
            <sc-reveal-password [for]="pw" />
          </sc-form-field>
          <sc-password-guidance #guide [password]="newPassword()" [email]="email" />
          <sc-form-field label="Confirm new password" [error]="err('confirm')">
            <input scInput #pw2 type="password" formControlName="confirm" autocomplete="new-password" />
            <sc-reveal-password [for]="pw2" />
          </sc-form-field>
          <button scButton type="submit" [block]="true" [disabled]="busy()">
            {{ busy() ? 'Saving…' : 'Set new password' }}
          </button>
        </form>
      }
    </div>
  `,
})
export class ResetPassword {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly link = takeLinkFragment(this.router);

  protected readonly email = this.link.get('email') ?? null;
  protected readonly token = this.link.get('token') ?? null;
  protected readonly form = new FormGroup(
    {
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
  protected readonly linkInvalid = signal(false);

  protected err(name: keyof typeof this.form.controls): string | null {
    return controlError(this.form.controls[name], this.submitted());
  }

  protected async submit(): Promise<void> {
    this.submitted.set(true);
    this.error.set(null);
    if (this.form.invalid || !this.email || !this.token) {
      focusFirstInvalid(this.host.nativeElement);
      return;
    }
    this.busy.set(true);
    try {
      await this.auth.resetPassword(this.email, this.token, this.form.controls.newPassword.value);
      await this.router.navigate(['/auth/login'], { queryParams: { reason: 'password-reset' } });
    } catch (e) {
      const error = ApiError.from(e);
      if (!applyServerErrors(this.form, error.fieldErrors)) {
        this.linkInvalid.set(error.code === 'invalid_link');
        this.error.set(error.userMessage);
      }
    } finally {
      this.busy.set(false);
    }
  }
}
