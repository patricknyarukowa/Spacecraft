import { ChangeDetectionStrategy, Component, ElementRef, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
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
} from '@spacecraft/shared/ui';

@Component({
  selector: 'sc-register',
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
        <p class="sc-eyebrow">Get started</p>
        <h1>Create your account</h1>
        <p>Capture your rooms, model them in 3D and try new ideas before you change a thing.</p>
      </header>

      <form class="auth__card sc-form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        @if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        }

        <sc-form-field label="Your name" [error]="err('displayName')">
          <input scInput type="text" formControlName="displayName" autocomplete="name" maxlength="100" />
        </sc-form-field>

        <sc-form-field label="Email" [error]="err('email')">
          <input scInput type="email" formControlName="email" autocomplete="email" inputmode="email" />
        </sc-form-field>

        <sc-form-field label="Password" [error]="err('password')" [describedBy]="guide.rulesId">
          <input scInput #pw type="password" formControlName="password" autocomplete="new-password" />
          <sc-reveal-password [for]="pw" />
        </sc-form-field>
        <sc-password-guidance
          #guide
          [password]="value().password"
          [email]="value().email"
          [displayName]="value().displayName"
        />

        <label class="sc-checkbox">
          <input
            type="checkbox"
            formControlName="privacy"
            [attr.aria-invalid]="err('privacy') ? 'true' : null"
          />
          <span>I have read the <a routerLink="/privacy" target="_blank">privacy notice</a>.</span>
        </label>
        @if (err('privacy')) {
          <p class="sc-field__error">{{ err('privacy') }}</p>
        }

        <button scButton type="submit" [block]="true" [disabled]="busy()">
          {{ busy() ? 'Creating account…' : 'Create account' }}
        </button>
      </form>

      <p class="auth__footer">Already have an account? <a routerLink="/auth/login">Sign in</a></p>
    </div>
  `,
})
export class Register {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly form = new FormGroup({
    displayName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(12), Validators.maxLength(128)],
    }),
    privacy: new FormControl(false, { nonNullable: true, validators: [Validators.requiredTrue] }),
  });
  protected readonly value = toSignal(this.form.valueChanges.pipe(map(() => this.form.getRawValue())), {
    initialValue: this.form.getRawValue(),
  });

  protected readonly submitted = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected err(name: keyof typeof this.form.controls): string | null {
    return controlError(this.form.controls[name], this.submitted(), {
      required: () =>
        name === 'privacy' ? 'Please confirm you have read the privacy notice.' : 'This field is required.',
    });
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
      const { email, password, displayName } = this.form.getRawValue();
      await this.auth.register(email.trim(), password, displayName.trim());
      // The address travels in navigation state, not the URL, so it never lands in logs or history.
      await this.router.navigateByUrl('/auth/check-email', { state: { email: email.trim() } });
    } catch (e) {
      const error = ApiError.from(e);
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
