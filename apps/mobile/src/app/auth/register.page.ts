import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonCheckbox,
  IonContent,
  IonHeader,
  IonInput,
  IonInputPasswordToggle,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import { Alert, PasswordGuidance, applyServerErrors, controlError } from '@spacecraft/shared/ui';
import { map } from 'rxjs';
import { environment } from '../../environments/environment';

/** Registration, then an in-place "check your email" step with a resend button. */
@Component({
  selector: 'sc-register-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    PasswordGuidance,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonTitle,
    IonContent,
    IonInput,
    IonInputPasswordToggle,
    IonCheckbox,
    IonButton,
    Alert,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './auth.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start"><ion-back-button defaultHref="/login" /></ion-buttons>
        <ion-title>Create account</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      <div class="auth">
        @if (sentTo()) {
          <h1>Check your email</h1>
          <p>
            We sent a confirmation link to <strong>{{ sentTo() }}</strong>. Open it to activate your account.
          </p>
          @if (message()) {
            <sc-alert tone="success">{{ message() }}</sc-alert>
          }
          <ion-button expand="block" fill="outline" (click)="resend()" [disabled]="busy()"
            >Send a new link</ion-button
          >
          <div class="links"><a routerLink="/login">Back to sign in</a></div>
        } @else {
          <h1>Create your account</h1>
          @if (error()) {
            <sc-alert tone="danger">{{ error() }}</sc-alert>
          }
          <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
            <ion-input
              label="Your name"
              labelPlacement="stacked"
              fill="outline"
              autocomplete="name"
              [maxlength]="100"
              formControlName="displayName"
              [errorText]="err('displayName')"
            />
            <ion-input
              label="Email"
              labelPlacement="stacked"
              fill="outline"
              type="email"
              inputmode="email"
              autocomplete="email"
              formControlName="email"
              [errorText]="err('email')"
            />
            <ion-input
              label="Password"
              labelPlacement="stacked"
              fill="outline"
              type="password"
              autocomplete="new-password"
              formControlName="password"
              [errorText]="err('password')"
              [attr.aria-describedby]="guide.rulesId"
            >
              <ion-input-password-toggle slot="end" />
            </ion-input>
            <sc-password-guidance
              #guide
              [password]="value().password"
              [email]="value().email"
              [displayName]="value().displayName"
            />
            <p class="hint">
              Read the <a [href]="privacyUrl" rel="noopener">privacy notice</a> (opens in your browser).
            </p>
            <ion-checkbox formControlName="privacy" labelPlacement="end" justify="start">
              I have read the privacy notice.
            </ion-checkbox>
            @if (form.controls.privacy.touched && form.controls.privacy.invalid) {
              <p class="error" role="alert">Please confirm you have read the privacy notice.</p>
            }
            <ion-button expand="block" type="submit" [disabled]="busy()">
              {{ busy() ? 'Creating account…' : 'Create account' }}
            </ion-button>
          </form>
          <div class="links">
            <span>Already have an account? <a routerLink="/login">Sign in</a></span>
          </div>
        }
      </div>
    </ion-content>
  `,
})
export class RegisterPage {
  private readonly auth = inject(AuthService);
  protected readonly privacyUrl = `${environment.webAppUrl}/privacy`;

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
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly sentTo = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);

  protected err(name: keyof typeof this.form.controls): string {
    return controlError(this.form.controls[name], true) ?? '';
  }

  protected async submit(): Promise<void> {
    this.form.markAllAsTouched();
    this.error.set(null);
    if (this.form.invalid) {
      return;
    }
    this.busy.set(true);
    try {
      const { email, password, displayName } = this.form.getRawValue();
      await this.auth.register(email.trim(), password, displayName.trim());
      this.sentTo.set(email.trim());
    } catch (e) {
      const error = ApiError.from(e);
      if (!applyServerErrors(this.form, error.fieldErrors)) {
        this.error.set(error.userMessage);
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async resend(): Promise<void> {
    const email = this.sentTo();
    if (!email) {
      return;
    }
    this.busy.set(true);
    try {
      this.message.set((await this.auth.resendConfirmation(email)).message);
    } catch (e) {
      this.message.set(ApiError.from(e).userMessage);
    } finally {
      this.busy.set(false);
    }
  }
}
