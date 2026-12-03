import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  IonButton,
  IonContent,
  IonHeader,
  IonInput,
  IonInputPasswordToggle,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { ApiError, AuthService, safeReturnUrl } from '@spacecraft/shared/data-access';
import { Alert, applyServerErrors, controlError } from '@spacecraft/shared/ui';

const NOTICES: Record<string, string> = {
  expired: 'Your session has ended. Please sign in again.',
  deleted: 'Your account and all its data have been deleted.',
  'signed-out': 'You have been signed out.',
};

@Component({
  selector: 'sc-login-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonContent,
    IonInput,
    IonInputPasswordToggle,
    IonButton,
    Alert,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar><ion-title>Spacecraft</ion-title></ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <div class="auth">
        <h1>Sign in</h1>
        @if (unconfirmed()) {
          <sc-alert tone="danger">
            Please confirm your email address first. Open the link we emailed you, then sign in.
          </sc-alert>
        } @else if (error()) {
          <sc-alert tone="danger">{{ error() }}</sc-alert>
        } @else if (notice()) {
          <sc-alert tone="success">{{ notice() }}</sc-alert>
        }

        <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
          <ion-input
            label="Email"
            labelPlacement="stacked"
            fill="outline"
            type="email"
            inputmode="email"
            autocomplete="username"
            formControlName="email"
            [errorText]="err('email')"
          />
          <ion-input
            label="Password"
            labelPlacement="stacked"
            fill="outline"
            type="password"
            autocomplete="current-password"
            formControlName="password"
            [errorText]="err('password')"
          >
            <ion-input-password-toggle slot="end" />
          </ion-input>
          <ion-button expand="block" type="submit" [disabled]="busy()">
            {{ busy() ? 'Signing in…' : 'Sign in' }}
          </ion-button>
        </form>

        <div class="links">
          <a routerLink="/forgot">Forgot your password?</a>
          <span>New to Spacecraft? <a routerLink="/register">Create an account</a></span>
        </div>
      </div>
    </ion-content>
  `,
})
export class LoginPage {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  readonly returnUrl = input<string>();
  readonly reason = input<string>();

  protected readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly unconfirmed = signal(false);
  protected readonly notice = computed(() => NOTICES[this.reason() ?? ''] ?? null);

  /** Ionic shows errorText only once the control is touched and invalid; the text itself is always computed. */
  protected err(name: keyof typeof this.form.controls): string {
    return controlError(this.form.controls[name], true) ?? '';
  }

  protected async submit(): Promise<void> {
    this.form.markAllAsTouched();
    this.error.set(null);
    this.unconfirmed.set(false);
    if (this.form.invalid) {
      return;
    }
    this.busy.set(true);
    try {
      const { email, password } = this.form.getRawValue();
      const result = await this.auth.login(email.trim(), password);
      if (result === 'two-factor') {
        await this.router.navigate(['/two-factor'], { queryParams: { returnUrl: this.returnUrl() } });
        return;
      }
      await this.router.navigateByUrl(
        result === 'password-change' ? '/change-password' : safeReturnUrl(this.returnUrl(), '/'),
        { replaceUrl: true },
      );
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
